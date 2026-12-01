// Transaction processing engine.
// initiate -> validate (ownership, status, limits) -> risk assessment -> reserve funds (hold)
// -> authorize -> process (ledger post or external rail) -> settle / fail / pending.
// Idempotency: (user_id, idempotency_key) is UNIQUE; a retried request returns the original
// result instead of moving money twice.
import { one, all, insert, update, run, tx, json } from '../db/index.js';
import { id, now, reference, AppError, maskAcct, fmt } from '../lib/util.js';
import * as L from './ledger.js';
import { assertCanDebit, assertCanCredit } from './accounts.js';
import { assess, recordRisk, checkLimits } from './risk.js';
import { notify } from './notifications.js';
import { audit } from './audit.js';
import { submitTransfer, pollTransfer } from '../adapters/sandbox.js';

export const TERMINAL = ['completed', 'failed', 'cancelled', 'reversed', 'refunded'];

function event(txId, status, note = null) {
  insert('transaction_events', { id: id('te_'), transaction_id: txId, status, note, created_at: now() });
}
export function setStatus(txId, status, patch = {}, note = null) {
  update('transactions', txId, { status, updated_at: now(), ...(status === 'completed' ? { completed_at: now() } : {}), ...patch });
  event(txId, status, note);
}

/**
 * Outgoing money movement.
 * spec: { user, session, source (bank_accounts row), type, rail, category, amountMinor, feeMinor,
 *         counterpartyName, screeningName (full legal name for sanctions screening; not stored), counterpartyKey, counterpartyDetail, purpose, note, idempotencyKey,
 *         dest (bank_accounts row, internal) | creditCode (system ledger code) | external ('instapay'|'pesonet'),
 *         beneficiaryCreatedAt, typedRecipient (recipient typed in, not saved), allowDuplicate, metadata, skipRisk, onCompleted(txRow),
 *         limitRail (limit channel when it differs from the settlement rail, e.g. bank cash-out) }
 */
export function sendMoney(spec) {
  const { user } = spec;
  if (spec.idempotencyKey) {
    const prior = one('SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', user.id, spec.idempotencyKey);
    if (prior) {
      if (prior.amount_minor !== spec.amountMinor) throw new AppError(409, 'idempotency_conflict', 'This request key was already used for a different payment.');
      return { ...view(prior), replayed: true };
    }
  }
  assertCanDebit(spec.source);
  if (spec.dest) assertCanCredit(spec.dest);
  if (spec.dest && spec.dest.id === spec.source.id) throw new AppError(422, 'same_account', 'Choose a different account to send to.');
  if (!spec.skipLimits) checkLimits(user.id, spec.limitRail || spec.rail, spec.amountMinor);
  const fee = spec.feeMinor || 0;
  const total = spec.amountMinor + fee;
  if (L.available(spec.source.ledger_account_id) < total) throw new AppError(422, 'insufficient_funds', `Not enough balance. You need ${fmt(total)} including fees.`);

  const risk = spec.skipRisk ? { score: 0, decision: 'approve', reasons: [] } : assess({
    userId: user.id, sessionDeviceId: spec.session?.device_id, amountMinor: spec.amountMinor, rail: spec.rail,
    counterpartyKey: spec.counterpartyKey, counterpartyName: spec.counterpartyName, screeningName: spec.screeningName,
    beneficiaryCreatedAt: spec.beneficiaryCreatedAt, typedRecipient: spec.typedRecipient, allowDuplicate: spec.allowDuplicate
  });

  const t = tx(() => {
    const row = {
      id: id('tx_'), reference: reference(), user_id: user.id, type: spec.type, rail: spec.rail, direction: 'debit', status: 'initiated',
      source_account_id: spec.source.id, dest_account_id: spec.dest?.id || null,
      counterparty_name: spec.counterpartyName || null, counterparty_detail: spec.counterpartyKey || null,
      amount_minor: spec.amountMinor, fee_minor: fee, currency: 'PHP', purpose: spec.purpose || null, note: spec.note || null,
      category: spec.category || 'transfer', idempotency_key: spec.idempotencyKey || null,
      risk_score: risk.score, risk_decision: risk.decision, failure_reason: null, external_ref: null, related_transaction_id: null,
      metadata: JSON.stringify({ ...(spec.metadata || {}), external: spec.external || undefined, creditCode: spec.creditCode || undefined }),
      created_at: now(), updated_at: now(), completed_at: null
    };
    insert('transactions', row);
    event(row.id, 'initiated');
    if (fee) insert('transaction_fees', { id: id('tf_'), transaction_id: row.id, kind: spec.rail + '_fee', amount_minor: fee, created_at: now() });
    recordRisk(user.id, row.id, risk);

    if (risk.decision === 'reject') {
      setStatus(row.id, 'failed', { failure_reason: 'Declined by our security checks. Contact support if you think this is a mistake.' }, risk.reasons.map(r => r.rule).join(','));
      return row;
    }
    L.placeHold(spec.source.ledger_account_id, row.id, total);
    if (risk.decision === 'review') {
      setStatus(row.id, 'pending', {}, 'held_for_review');
      insert('compliance_reviews', { id: id('cr_'), subject_type: 'transaction', subject_id: row.id, user_id: user.id, reason: risk.reasons.map(r => r.detail).join('; '), status: 'open', created_at: now() });
      return row;
    }
    setStatus(row.id, 'authorized');
    process(row.id, spec);
    return row;
  });
  const final = one('SELECT * FROM transactions WHERE id = ?', t.id);
  afterStatus(final);
  audit('user', user.id, 'transaction.' + final.type, { targetType: 'transaction', targetId: final.id, details: { status: final.status, amount: final.amount_minor, rail: final.rail } });
  return view(final);
}

/** Moves an authorized transaction forward. Runs inside the caller's tx. */
function process(txId, spec) {
  const row = one('SELECT * FROM transactions WHERE id = ?', txId);
  const src = one('SELECT * FROM bank_accounts WHERE id = ?', row.source_account_id);
  setStatus(txId, 'processing');
  if (spec.external) {
    const r = submitTransfer(spec.external, { amountMinor: row.amount_minor });
    insert('external_settlements', { id: id('xs_'), transaction_id: txId, rail: spec.external, provider_ref: r.providerRef, status: r.status, settle_after: r.settleAfter || null, response: JSON.stringify(r), created_at: now(), updated_at: now() });
    update('transactions', txId, { external_ref: r.providerRef });
    if (r.status === 'failed') { L.closeHolds(txId, 'released'); setStatus(txId, 'failed', { failure_reason: r.reason }, 'rail_declined'); return; }
    if (r.status === 'pending') { event(txId, 'processing', 'awaiting_settlement'); return; }
    postOutgoing(row, src, spec.external === 'pesonet' ? 'CLEARING_PESONET' : 'CLEARING_INSTAPAY');
    return;
  }
  if (spec.dest || row.dest_account_id) {
    const dest = spec.dest || one('SELECT * FROM bank_accounts WHERE id = ?', row.dest_account_id);
    L.post({ transactionId: txId, description: `Transfer ${row.reference}`, lines: [
      { account: src.ledger_account_id, debit: row.amount_minor + row.fee_minor },
      { account: dest.ledger_account_id, credit: row.amount_minor },
      { account: L.sys('FEE_REVENUE'), credit: row.fee_minor }
    ] });
    L.closeHolds(txId, 'captured');
    setStatus(txId, 'completed');
    if (dest.user_id !== row.user_id) mirrorCredit(row, src, dest);
    spec.onCompleted?.(row);
    return;
  }
  postOutgoing(row, src, spec.creditCode);
  spec.onCompleted?.(row);
}

function postOutgoing(row, src, creditCode) {
  L.post({ transactionId: row.id, description: `${row.type} ${row.reference}`, lines: [
    { account: src.ledger_account_id, debit: row.amount_minor + row.fee_minor },
    { account: L.sys(creditCode), credit: row.amount_minor },
    { account: L.sys('FEE_REVENUE'), credit: row.fee_minor }
  ] });
  L.closeHolds(row.id, 'captured');
  setStatus(row.id, 'completed');
}

/** The recipient of an on-us transfer gets their own credit record (same journal entry). */
function mirrorCredit(row, src, dest) {
  const sender = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', row.user_id) || {};
  const m = {
    id: id('tx_'), reference: row.reference + 'C', user_id: dest.user_id, type: 'transfer_in', rail: row.rail, direction: 'credit', status: 'completed',
    source_account_id: null, dest_account_id: dest.id, counterparty_name: [sender.first_name, sender.last_name].filter(Boolean).join(' ') || 'Transfer',
    counterparty_detail: src.account_number, amount_minor: row.amount_minor, fee_minor: 0, currency: 'PHP', purpose: row.purpose, note: row.note,
    category: 'income', idempotency_key: null, risk_score: 0, risk_decision: 'approve', failure_reason: null, external_ref: null,
    related_transaction_id: row.id, metadata: null, created_at: now(), updated_at: now(), completed_at: now()
  };
  insert('transactions', m);
  event(m.id, 'completed');
  update('transactions', row.id, { related_transaction_id: m.id });
  notify(dest.user_id, 'transaction', 'Money received', `${fmt(row.amount_minor)} from ${m.counterparty_name} to ${dest.nickname}.`, { transactionId: m.id });
}

/** Money coming in from outside (cash in, linked bank pull, interest, refunds). */
export function receiveMoney({ user, dest, type, rail, category = 'income', amountMinor, feeMinor = 0, debitCode = 'SETTLEMENT', counterpartyName, counterpartyKey, note, status = 'completed', metadata, idempotencyKey, lines }) {
  assertCanCredit(dest);
  if (idempotencyKey) {
    const prior = one('SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', user.id, idempotencyKey);
    if (prior) {
      if (prior.amount_minor !== amountMinor) throw new AppError(409, 'idempotency_conflict', 'This request key was already used for a different payment.');
      return { ...view(prior), replayed: true };
    }
  }
  return tx(() => {
    const row = {
      id: id('tx_'), reference: reference(), user_id: user.id, type, rail, direction: 'credit', status: 'initiated',
      source_account_id: null, dest_account_id: dest.id, counterparty_name: counterpartyName || null, counterparty_detail: counterpartyKey || null,
      amount_minor: amountMinor, fee_minor: feeMinor, currency: 'PHP', purpose: null, note: note || null, category,
      idempotency_key: idempotencyKey || null, risk_score: 0, risk_decision: 'approve', failure_reason: null, external_ref: null,
      related_transaction_id: null, metadata: metadata ? JSON.stringify(metadata) : null, created_at: now(), updated_at: now(), completed_at: null
    };
    insert('transactions', row);
    event(row.id, 'initiated');
    if (status === 'completed') creditPost(row, dest, debitCode, lines);
    else setStatus(row.id, status);
    const final = one('SELECT * FROM transactions WHERE id = ?', row.id);
    afterStatus(final);
    return view(final);
  });
}
function creditPost(row, dest, debitCode, lines) {
  L.post({ transactionId: row.id, description: `${row.type} ${row.reference}`, lines: lines || [
    { account: L.sys(debitCode), debit: row.amount_minor },
    { account: dest.ledger_account_id, credit: row.amount_minor - row.fee_minor },
    { account: L.sys('FEE_REVENUE'), credit: row.fee_minor }
  ] });
  setStatus(row.id, 'completed');
}
/** Settles a pending incoming credit (e.g. over-the-counter cash in once the agent confirms). */
export function completeIncoming(txId, debitCode = 'CLEARING_CASH') {
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ?', txId);
    if (!row || row.direction !== 'credit' || TERMINAL.includes(row.status)) throw new AppError(409, 'not_pending', 'This transaction is not pending.');
    creditPost(row, one('SELECT * FROM bank_accounts WHERE id = ?', row.dest_account_id), debitCode);
    const final = one('SELECT * FROM transactions WHERE id = ?', txId);
    afterStatus(final);
    return view(final);
  });
}

function afterStatus(row) {
  const amt = fmt(row.amount_minor);
  const to = row.counterparty_name ? ` to ${row.counterparty_name}` : '';
  const map = {
    completed: row.direction === 'debit' ? ['Payment sent', `${amt}${to} was successful. Ref ${row.reference}.`] : ['Money received', `${amt} was added to your account. Ref ${row.reference}.`],
    failed: ['Payment failed', `${amt}${to} did not go through. ${row.failure_reason || ''} Any held funds were released.`],
    pending: row.risk_decision === 'review' ? ['Payment under review', `${amt}${to} is being checked by our team. Funds are on hold until then.`] : ['Payment pending', `${amt}${to} is pending.`],
    processing: ['Payment processing', `${amt}${to} is on its way. We'll tell you when it arrives.`]
  };
  const m = map[row.status];
  // A mobile load is only "sent" once the network accepts it: the load engine sends that one message.
  if (row.type === 'mobile_load' && row.status === 'completed') return;
  if (m && !(row.direction === 'credit' && row.type === 'interest')) notify(row.user_id, 'transaction', m[0], m[1].replace(/\s+/g, ' ').trim(), { transactionId: row.id });
}

// ----- background settlement + review outcomes ------------------------------------------
export function settlePending() {
  const rows = all("SELECT xs.*, t.status tstatus FROM external_settlements xs JOIN transactions t ON t.id = xs.transaction_id WHERE xs.status = 'pending'");
  let n = 0;
  for (const s of rows) {
    const r = pollTransfer(s);
    if (r.status !== 'completed' && r.status !== 'failed') continue;
    tx(() => {
      const row = one('SELECT * FROM transactions WHERE id = ?', s.transaction_id);
      if (TERMINAL.includes(row.status)) { update('external_settlements', s.id, { status: row.status === 'completed' ? 'completed' : 'failed', updated_at: now() }); return; }
      if (r.status === 'failed') {
        // Rejected or returned by the receiving bank after acceptance. Nothing was posted yet, so
        // releasing the hold gives the customer the amount and the fee back.
        L.closeHolds(row.id, 'released');
        setStatus(row.id, 'failed', { failure_reason: r.reason || 'The receiving bank returned the transfer.' }, 'rail_returned');
        update('external_settlements', s.id, { status: 'failed', response: JSON.stringify({ ...(json(s.response) || {}), poll: r }), updated_at: now() });
      } else {
        const src = one('SELECT * FROM bank_accounts WHERE id = ?', row.source_account_id);
        postOutgoing(row, src, s.rail === 'pesonet' ? 'CLEARING_PESONET' : 'CLEARING_INSTAPAY');
        update('external_settlements', s.id, { status: 'completed', updated_at: now() });
      }
      afterStatus(one('SELECT * FROM transactions WHERE id = ?', row.id));
    });
    n++;
  }
  return n;
}

export function approveReview(txId, adminId) {
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ?', txId);
    if (!row || row.status !== 'pending') throw new AppError(409, 'not_pending', 'Transaction is not awaiting review.');
    const meta = json(row.metadata) || {};
    // The recipient may have been closed (or locked into a time deposit) while the payment waited:
    // fail it and return the hold instead of crediting an account that can't take money.
    const dest = row.dest_account_id && one('SELECT * FROM bank_accounts WHERE id = ?', row.dest_account_id);
    if (dest) {
      try { assertCanCredit(dest); } catch {
        L.closeHolds(txId, 'released');
        setStatus(txId, 'failed', { failure_reason: 'The receiving account can no longer receive money.', risk_decision: 'approved_after_review' }, 'approved_by:' + adminId + ';recipient_unavailable');
        const failed = one('SELECT * FROM transactions WHERE id = ?', txId);
        afterStatus(failed);
        return view(failed);
      }
    }
    setStatus(txId, 'authorized', { risk_decision: 'approved_after_review' }, 'approved_by:' + adminId);
    process(txId, { external: meta.external || null, creditCode: meta.creditCode || null });
    run("UPDATE bill_payments SET confirmation_code = ? WHERE transaction_id = ? AND confirmation_code IS NULL", 'BC' + id().slice(0, 8).toUpperCase(), txId);
    const final = one('SELECT * FROM transactions WHERE id = ?', txId);
    afterStatus(final);
    return view(final);
  });
}
export function rejectReview(txId, adminId, reason = 'Declined after a security review.') {
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ?', txId);
    if (!row || row.status !== 'pending') throw new AppError(409, 'not_pending', 'Transaction is not awaiting review.');
    L.closeHolds(txId, 'released');
    setStatus(txId, 'failed', { failure_reason: reason, risk_decision: 'rejected_after_review' }, 'rejected_by:' + adminId);
    afterStatus(one('SELECT * FROM transactions WHERE id = ?', txId));
  });
}
export function cancel(userId, txId) {
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ? AND user_id = ?', txId, userId);
    if (!row) throw new AppError(404, 'not_found', 'Transaction not found.');
    if (row.status !== 'pending' || row.risk_decision !== 'review') throw new AppError(409, 'not_cancellable', 'Only payments waiting for review can be cancelled.');
    L.closeHolds(txId, 'released');
    setStatus(txId, 'cancelled', {}, 'cancelled_by_customer');
    run("UPDATE compliance_reviews SET status = 'rejected', notes = 'cancelled by customer', decided_at = ? WHERE subject_id = ? AND status = 'open'", now(), txId);
  });
}

/** Time-deposit placements and payouts move money into and out of a locked deposit account.
 *  Reversing them would let money leave a running deposit (or refill a closed one), so they never reverse. */
export const TIME_DEPOSIT_TYPES = ['time_deposit', 'time_deposit_payout'];
export const refundedSoFar = txId => one("SELECT COALESCE(SUM(amount_minor),0) s FROM transactions WHERE related_transaction_id = ? AND type = 'refund' AND status = 'completed'", txId).s;
export const REFUNDABLE_TYPES = ['qr_payment', 'bill_payment', 'card_purchase'];
/** What staff may still request for a transaction (a DB row or a view): the same rules that
 *  reverseTransaction / refundTransaction enforce, so the back office only offers what would work
 *  (audit H15). The recipient's balance for a reversal is only known when it runs. */
export function correctionOptions(t) {
  const ok = t.status === 'completed' && t.direction === 'debit' && !TIME_DEPOSIT_TYPES.includes(t.type);
  const refunded = ok ? refundedSoFar(t.id) : 0;
  const refundableMinor = ok && REFUNDABLE_TYPES.includes(t.type) ? Math.max(0, (t.amount_minor ?? t.amountMinor) - refunded) : 0;
  return { reversible: ok && refunded === 0, refundable: refundableMinor > 0, refundableMinor, refundedMinor: refunded };
}

/** Reversal: posts mirror journal entries. Used through admin maker-checker approval, and by the load
 *  engine when the network rejects a paid top-up ({ quiet }: the caller sends its own notification). */
export function reverseTransaction(txId, reason, { quiet = false } = {}) {
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ?', txId);
    if (!row || row.status !== 'completed' || row.direction !== 'debit') throw new AppError(409, 'not_reversible', 'Only completed outgoing transactions can be reversed.');
    if (TIME_DEPOSIT_TYPES.includes(row.type)) throw new AppError(409, 'time_deposit_transaction', 'Time deposit placements and payouts cannot be reversed. The customer can close the deposit early instead.');
    if (refundedSoFar(txId) > 0) throw new AppError(409, 'partly_refunded', 'Part of this payment was already refunded. Refund the rest instead of reversing it.');
    const entries = all('SELECT id FROM journal_entries WHERE transaction_id = ? AND reverses_entry_id IS NULL', txId);
    if (row.dest_account_id) {
      const dest = one('SELECT * FROM bank_accounts WHERE id = ?', row.dest_account_id);
      if (L.available(dest.ledger_account_id) < row.amount_minor) throw new AppError(422, 'recipient_insufficient', 'Recipient no longer has the funds; open a dispute instead.');
    }
    for (const e of entries) L.reverse(e.id, `Reversal of ${row.reference}: ${reason}`);
    setStatus(txId, 'reversed', {}, reason);
    if (row.related_transaction_id) setStatus(row.related_transaction_id, 'reversed', {}, reason);
    if (!quiet) notify(row.user_id, 'transaction', 'Payment reversed', `${fmt(row.amount_minor + row.fee_minor)} from ref ${row.reference} was returned to your account.`, { transactionId: txId });
    return view(one('SELECT * FROM transactions WHERE id = ?', txId));
  });
}

/** Refund from the payee side (merchant / biller) as a new credit linked to the original. */
/** Several partial refunds are allowed, up to the original amount. The original becomes 'refunded'
 *  only once fully refunded (until then it stays 'completed', so the rest can still be refunded).
 *  The credit, the link and the status change commit together. */
export function refundTransaction(txId, amountMinor, reason) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new AppError(422, 'invalid_amount', 'Enter a refund amount above 0.');
  return tx(() => {
    const row = one('SELECT * FROM transactions WHERE id = ?', txId);
    if (!row || row.status !== 'completed' || !REFUNDABLE_TYPES.includes(row.type)) throw new AppError(409, 'not_refundable', 'Only completed merchant, bill or card payments can be refunded.');
    const left = row.amount_minor - refundedSoFar(txId);
    if (amountMinor > left) throw new AppError(422, 'refund_too_large', `The refund is more than what is left to refund (${fmt(left)}).`);
    const code = row.type === 'qr_payment' ? 'MERCHANT_PAYABLE' : row.type === 'bill_payment' ? 'CLEARING_BILLS' : 'CLEARING_CARD';
    const user = one('SELECT * FROM users WHERE id = ?', row.user_id);
    const dest = one('SELECT * FROM bank_accounts WHERE id = ?', row.source_account_id);
    const r = receiveMoney({ user, dest, type: 'refund', rail: row.rail, category: 'refund', amountMinor, debitCode: code, counterpartyName: row.counterparty_name, note: reason, metadata: { originalId: txId } });
    update('transactions', r.id, { related_transaction_id: txId });
    if (amountMinor === left) setStatus(txId, 'refunded', {}, reason);
    else event(txId, 'completed', 'partial_refund');
    return { ...r, refundedMinor: row.amount_minor - left + amountMinor, remainingMinor: left - amountMinor };
  });
}

// ----- read models ----------------------------------------------------------------------
export function view(t) {
  if (!t) return null;
  const src = t.source_account_id && one('SELECT nickname, account_number FROM bank_accounts WHERE id = ?', t.source_account_id);
  const dst = t.dest_account_id && one('SELECT nickname, account_number, user_id FROM bank_accounts WHERE id = ?', t.dest_account_id);
  const ownDest = dst && dst.user_id === t.user_id;
  return {
    id: t.id, reference: t.reference, type: t.type, rail: t.rail, direction: t.direction, status: t.status,
    amountMinor: t.amount_minor, feeMinor: t.fee_minor,
    totalMinor: t.direction === 'debit' ? t.amount_minor + t.fee_minor : t.amount_minor - t.fee_minor,
    counterpartyName: t.counterparty_name, counterpartyDetail: t.counterparty_detail && /^\d{8,}$/.test(t.counterparty_detail) ? maskAcct(t.counterparty_detail) : t.counterparty_detail,
    purpose: t.purpose, note: t.note, category: t.category, failureReason: t.failure_reason, externalRef: t.external_ref,
    riskDecision: t.risk_decision, createdAt: t.created_at, completedAt: t.completed_at,
    source: src ? { nickname: src.nickname, number: maskAcct(src.account_number) } : null,
    dest: dst ? { nickname: ownDest ? dst.nickname : null, number: maskAcct(dst.account_number) } : null,
    metadata: json(t.metadata)
  };
}
export function detail(userId, txId) {
  const t = one('SELECT * FROM transactions WHERE id = ? AND user_id = ?', txId, userId);
  if (!t) throw new AppError(404, 'not_found', 'Transaction not found.');
  const v = view(t);
  v.events = all('SELECT status, note, created_at createdAt FROM transaction_events WHERE transaction_id = ? ORDER BY created_at', txId)
    .map(e => ({ ...e, note: /^(held_for_review|awaiting_settlement|rail_declined|rail_returned|cancelled_by_customer)$/.test(e.note || '') ? e.note : null }));
  v.fees = all('SELECT kind, amount_minor amountMinor FROM transaction_fees WHERE transaction_id = ?', txId);
  const bp = one('SELECT b.name biller, bp.reference, bp.confirmation_code FROM bill_payments bp JOIN billers b ON b.id = bp.biller_id WHERE bp.transaction_id = ?', txId);
  if (bp) v.bill = bp;
  v.cancellable = t.status === 'pending' && t.risk_decision === 'review';
  return v;
}

export function history(userId, f = {}) {
  const where = ['user_id = ?'], p = [userId];
  if (f.accountId) { where.push('(source_account_id = ? OR dest_account_id = ?)'); p.push(f.accountId, f.accountId); }
  if (f.direction === 'in') where.push("direction = 'credit'");
  if (f.direction === 'out') where.push("direction = 'debit'");
  if (f.type) { const ts = String(f.type).split(',').filter(Boolean).slice(0, 20); where.push(`type IN (${ts.map(() => '?').join(',')})`); p.push(...ts); }
  // exclude=interest: daily interest postings are left out of "All" lists (audit M13).
  if (f.exclude) { const xs = String(f.exclude).split(',').filter(Boolean).slice(0, 20); where.push(`type NOT IN (${xs.map(() => '?').join(',')})`); p.push(...xs); }
  if (f.category) { where.push('category = ?'); p.push(f.category); }
  if (f.status) { where.push('status = ?'); p.push(f.status); }
  if (f.from) { where.push('created_at >= ?'); p.push(+f.from); }
  if (f.to) { where.push('created_at <= ?'); p.push(+f.to); }
  if (f.q) { where.push('(counterparty_name LIKE ? OR reference LIKE ? OR note LIKE ? OR purpose LIKE ?)'); const q = '%' + String(f.q).slice(0, 40) + '%'; p.push(q, q, q, q); }
  const limit = Math.min(+f.limit || 50, 200), offset = Math.max(+f.offset || 0, 0);
  const rows = all(`SELECT * FROM transactions WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...p, limit + 1, offset);
  return { items: rows.slice(0, limit).map(view), hasMore: rows.length > limit };
}
