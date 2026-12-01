// Payment engine: bills (directory, saved billers, validation, scheduled & recurring),
// QR payments (QR Ph parse/validate, merchant + P2P, payment requests), cash in / cash out.
import { one, all, insert, update, run, tx, json } from '../db/index.js';
import { randomInt } from 'node:crypto';
import { id, now, AppError, bad, notFound, forbidden, str, fmt, maskAcct, MANILA_MS } from '../lib/util.js';
import { sendMoney, receiveMoney, completeIncoming } from './transactions.js';
import { feeFor, checkChannel } from './risk.js';
import { config } from '../config.js';
import { primaryAccount, owned, byNumber } from './accounts.js';
import { notify } from './notifications.js';
import * as QR from '../lib/qrph.js';
import { billerValidate, billerPay, merchantByRef, cashAgents, BANKS, nameInquiry } from '../adapters/sandbox.js';

// ----- bills ---------------------------------------------------------------------------
export const BILLER_CATEGORIES = [
  { code: 'electricity', name: 'Electricity', icon: 'i-trend-up', color: 'amber' },
  { code: 'water', name: 'Water', icon: 'i-refresh', color: 'blue' },
  { code: 'telco', name: 'Internet & phone', icon: 'i-phone', color: 'violet' },
  { code: 'cable', name: 'Cable & streaming', icon: 'i-play', color: 'cyan' },
  { code: 'government', name: 'Government', icon: 'i-bank', color: 'lime' },
  { code: 'credit_card', name: 'Credit cards', icon: 'i-card', color: 'orange' },
  { code: 'loans', name: 'Loans', icon: 'i-wallet', color: 'green' },
  { code: 'insurance', name: 'Insurance', icon: 'i-shield', color: 'red' }
];
export const billers = (category, q) => all(
  `SELECT id, code, name, category, reference_label, reference_hint, fee_minor FROM billers WHERE active = 1
   ${category ? 'AND category = ?' : ''} ${q ? 'AND name LIKE ?' : ''} ORDER BY name`,
  ...[category, q && '%' + String(q).slice(0, 40) + '%'].filter(Boolean)
).map(b => ({ id: b.id, code: b.code, name: b.name, category: b.category, referenceLabel: b.reference_label, referenceHint: b.reference_hint, feeMinor: b.fee_minor }));

export function savedBillers(userId) {
  return all(`SELECT s.id, s.reference, s.nickname, b.id biller_id, b.name, b.category, b.reference_label FROM saved_billers s JOIN billers b ON b.id = s.biller_id
    WHERE s.user_id = ? AND s.removed_at IS NULL ORDER BY s.created_at DESC`, userId)
    .map(r => ({ id: r.id, reference: r.reference, nickname: r.nickname, billerId: r.biller_id, billerName: r.name, category: r.category, referenceLabel: r.reference_label }));
}
export function saveBiller(userId, billerId, reference, nickname) {
  const b = one('SELECT * FROM billers WHERE id = ?', billerId);
  if (!b) throw notFound('Biller');
  const v = billerValidate(b, reference);
  if (!v.ok) throw bad('reference_invalid', v.error);
  const ex = one('SELECT id FROM saved_billers WHERE user_id = ? AND biller_id = ? AND reference = ?', userId, billerId, reference);
  if (ex) { update('saved_billers', ex.id, { removed_at: null, nickname: str(nickname, 40) || null }); return ex.id; }
  const row = { id: id('sb_'), user_id: userId, biller_id: billerId, reference, nickname: str(nickname, 40) || null, created_at: now(), removed_at: null };
  insert('saved_billers', row);
  return row.id;
}
export const removeSavedBiller = (userId, sid) => run('UPDATE saved_billers SET removed_at = ? WHERE id = ? AND user_id = ?', now(), sid, userId);

export function validateBill(billerId, reference) {
  const b = one('SELECT * FROM billers WHERE id = ? AND active = 1', billerId);
  if (!b) throw notFound('Biller');
  const ref = str(reference, 30).replace(/\s/g, '');
  const v = billerValidate(b, ref);
  if (!v.ok) throw bad('reference_invalid', v.error);
  return { biller: b, reference: ref, feeMinor: b.fee_minor };
}

export function payBill({ user, session, accountId, billerId, reference, amountMinor, idempotencyKey, scheduleId = null, save, nickname }) {
  const { biller, reference: ref } = validateBill(billerId, reference);
  const source = owned(user.id, accountId);
  const t = sendMoney({
    user, session, source, type: 'bill_payment', rail: 'biller', category: 'bills', amountMinor, feeMinor: biller.fee_minor,
    counterpartyName: biller.name, counterpartyKey: `bill:${biller.code}:${ref}`, creditCode: 'CLEARING_BILLS',
    idempotencyKey, metadata: { billerId, reference: ref, scheduleId }, allowDuplicate: !!scheduleId
  });
  if (!t.replayed) {
    const conf = t.status === 'completed' ? billerPay().confirmation : null;
    insert('bill_payments', { id: id('bp_'), transaction_id: t.id, biller_id: biller.id, reference: ref, schedule_id: scheduleId, confirmation_code: conf });
    if (save) saveBiller(user.id, biller.id, ref, nickname);
  }
  return t;
}
export const billHistory = userId => all(`SELECT t.*, bp.reference bill_ref, bp.confirmation_code, b.name biller FROM bill_payments bp
  JOIN transactions t ON t.id = bp.transaction_id JOIN billers b ON b.id = bp.biller_id WHERE t.user_id = ? ORDER BY t.created_at DESC LIMIT 100`, userId)
  .map(r => ({ id: r.id, reference: r.reference, biller: r.biller, billReference: r.bill_ref, confirmation: r.confirmation_code, amountMinor: r.amount_minor, feeMinor: r.fee_minor, status: r.status, createdAt: r.created_at }));

// ----- scheduled & recurring payments ---------------------------------------------------
export function schedule(userId, { kind, payload, amountMinor, frequency, startAt }) {
  if (!['once', 'weekly', 'monthly'].includes(frequency)) throw bad('frequency', 'Choose how often to pay.');
  const start = +startAt;
  if (!start || start < now() - 60e3) throw bad('start_date', 'Choose a date from today onward.');
  const row = { id: id('sp_'), user_id: userId, kind, payload: JSON.stringify(payload), amount_minor: amountMinor, frequency, next_run_at: start, status: 'active', last_run_at: null, last_transaction_id: null, last_error: null, created_at: now() };
  insert('scheduled_payments', row);
  return row.id;
}
const RAIL_NAME = { own: 'Between my accounts', lux: config.brandName + ' transfer', instapay: 'InstaPay', pesonet: 'PESONet' };
export const schedules = userId => all("SELECT * FROM scheduled_payments WHERE user_id = ? AND status IN ('active','paused') ORDER BY next_run_at", userId).map(s => {
  const p = json(s.payload) || {};
  const b = p.billerId && one('SELECT name FROM billers WHERE id = ?', p.billerId);
  const g = p.goalId && one('SELECT name FROM savings_goals WHERE id = ?', p.goalId);
  const src = p.sourceAccountId && one('SELECT nickname FROM bank_accounts WHERE id = ?', p.sourceAccountId);
  const transfer = s.kind === 'transfer' ? {
    recipient: p.recipient?.maskedName || p.recipient?.name, bankName: p.recipient?.bankName, accountMasked: p.recipient?.accountNumber ? maskAcct(p.recipient.accountNumber) : null,
    rail: p.rail, railName: RAIL_NAME[p.rail] || p.rail, sourceName: src?.nickname || null, purpose: p.purpose || null, note: p.note || null, feeMinor: p.rail === 'own' ? 0 : feeFor(p.rail)
  } : null;
  return { id: s.id, kind: s.kind, title: b ? b.name : g ? `Auto-save · ${g.name}` : transfer ? `To ${transfer.recipient}` : 'Scheduled transfer', reference: p.reference || null, amountMinor: s.amount_minor, frequency: s.frequency, nextRunAt: s.next_run_at, endAt: p.endAt || null, status: s.status, lastError: s.last_error, lastRunAt: s.last_run_at, lastTransactionId: s.last_transaction_id, transfer };
});
export function setScheduleStatus(userId, sid, status) {
  const s = one('SELECT * FROM scheduled_payments WHERE id = ?', sid);
  if (!s) throw notFound('Schedule');
  if (s.user_id !== userId) throw forbidden();
  if (!['active', 'paused'].includes(s.status)) throw bad('schedule_closed', 'This schedule has already ended.');
  // Resuming never sends missed dates in a burst: move to the next date that is still ahead.
  if (status === 'active' && s.status === 'paused' && s.next_run_at < now()) {
    if (s.frequency === 'once') throw bad('date_passed', 'This date has passed. Cancel it and schedule a new one.');
    const p = json(s.payload) || {};
    let next = s.next_run_at;
    while (next < now()) next = nextRun(next, s.frequency, p.anchorDay);
    if (p.endAt && next > p.endAt) throw bad('schedule_ended', 'The end date of this schedule has passed.');
    update('scheduled_payments', sid, { status, next_run_at: next });
    return;
  }
  update('scheduled_payments', sid, { status });
}
/** Next run date. Monthly runs keep the original day of the month (anchorDay), moved to the
 *  last day in shorter months: a schedule on the 31st runs Jan 31, Feb 28, Mar 31. */
export const nextRun = (t, f, anchorDay) => {
  if (f === 'weekly') return t + 7 * 864e5;               // Manila has no daylight saving
  // Calendar arithmetic on Manila wall-clock time (UTC methods on t + 8 h), independent of the
  // server's own time zone (audit L37).
  const d = new Date(t + MANILA_MS);
  const day = anchorDay || d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.getTime() - MANILA_MS;
};

/** Sends one occurrence of a scheduled transfer. Balance, limits and fraud rules are checked
 *  now, at send time, exactly as for a transfer made in the app. */
function runScheduledTransfer(user, s, p, key) {
  if (user.status !== 'active') throw bad('user_inactive', 'Your profile is not active.');
  const source = one('SELECT * FROM bank_accounts WHERE id = ? AND user_id = ?', p.sourceAccountId, user.id);
  if (!source || source.status === 'closed') throw bad('source_missing', 'The account to send from is no longer open.');
  const dest = p.recipient.destAccountId ? one('SELECT * FROM bank_accounts WHERE id = ?', p.recipient.destAccountId) : null;
  if ((p.rail === 'lux' || p.rail === 'own') && (!dest || dest.status === 'closed')) throw bad('recipient_closed', 'The receiving account is no longer open.');
  return sendMoney({
    user, source, dest, external: ['instapay', 'pesonet'].includes(p.rail) ? p.rail : null,
    type: p.rail === 'own' ? 'transfer_own' : p.rail === 'lux' ? 'transfer_p2p' : 'transfer_' + p.rail, rail: p.rail,
    category: p.rail === 'own' ? 'savings' : 'transfer', amountMinor: s.amount_minor, feeMinor: p.rail === 'own' ? 0 : feeFor(p.rail),
    counterpartyName: p.rail === 'own' ? p.recipient.name : p.recipient.maskedName, screeningName: p.recipient.name, counterpartyKey: p.recipient.accountNumber,
    purpose: p.purpose || null, note: p.note || null, idempotencyKey: key, beneficiaryCreatedAt: p.beneficiaryCreatedAt, typedRecipient: !!p.typedRecipient, allowDuplicate: true,
    skipRisk: p.rail === 'own', skipLimits: p.rail === 'own', metadata: { bankCode: p.recipient.bankCode, bankName: p.recipient.bankName, scheduleId: s.id }
  });
}

/** Notification data for a schedule reminder: the app opens the matching screen (audit L28). */
const schedData = (s, p) => ({ scheduleId: s.id, scheduleKind: s.kind, ...(s.kind === 'goal_deposit' && p?.goalId ? { goalId: p.goalId } : {}) });
/** A date missed by more than this (server down) is skipped and the customer told, never sent late. */
const STALE_MS = 864e5;
/** The first run date after `from` that is still ahead of now (null for a one-off schedule). Monthly
 *  runs keep anchorDay. Missed dates in between are skipped, so a schedule never sends a burst. */
function upcoming(s, p, from) {
  if (s.frequency === 'once') return null;
  let next = nextRun(from, s.frequency, p.anchorDay);
  while (next <= now()) next = nextRun(next, s.frequency, p.anchorDay);
  return next;
}

/** Background job: executes due schedules, at most one occurrence per schedule per run.
 *  Idempotency key = schedule id + run timestamp. */
export function runSchedules(goalDeposit) {
  for (const s of all("SELECT * FROM scheduled_payments WHERE status = 'active' AND next_run_at <= ?", now())) {
    const user = one('SELECT * FROM users WHERE id = ?', s.user_id);
    const p = json(s.payload) || {};
    const what = s.kind === 'transfer' ? `${fmt(s.amount_minor)} to ${p.recipient?.maskedName || 'your recipient'}` : fmt(s.amount_minor);
    let txId = null, err = null;
    if (s.next_run_at < now() - STALE_MS) {
      const due = new Date(s.next_run_at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
      err = `Missed on ${due}: not sent because the service was unavailable.`;
      notify(s.user_id, 'reminder', s.kind === 'transfer' ? 'Scheduled transfer missed' : 'Scheduled payment missed',
        `${what} due ${due} was not sent because our service was unavailable. ${s.frequency === 'once' ? 'Send it again if it is still needed.' : 'The next one goes out as scheduled.'}`, schedData(s, p));
    } else {
      try {
        // Locked, closed or under-review customers move no money, whatever kind of schedule it is.
        if (!user || user.status !== 'active') throw bad('user_inactive', 'Your profile is not active.');
        const key = `sched:${s.id}:${s.next_run_at}`;
        if (s.kind === 'bill') txId = payBill({ user, accountId: p.accountId, billerId: p.billerId, reference: p.reference, amountMinor: s.amount_minor, idempotencyKey: key, scheduleId: s.id }).id;
        else if (s.kind === 'goal_deposit') txId = goalDeposit(user, p.goalId, s.amount_minor, key).id;
        else if (s.kind === 'transfer') txId = runScheduledTransfer(user, s, p, key).id;
      } catch (e) {
        err = e.message;
        notify(s.user_id, 'reminder', s.kind === 'transfer' ? 'Scheduled transfer failed' : 'Scheduled payment failed',
          s.kind === 'transfer' ? `${what} was not sent: ${e.message}` : `${what} could not be paid: ${e.message}`, schedData(s, p));
      }
    }
    const next = upcoming(s, p, s.next_run_at);
    const done = !next || (p.endAt && next > p.endAt);
    update('scheduled_payments', s.id, {
      last_run_at: now(), last_transaction_id: txId, last_error: err,
      ...(done ? { status: 'completed' } : { next_run_at: next })
    });
    if (done && s.kind === 'transfer' && s.frequency !== 'once') notify(s.user_id, 'reminder', 'Repeating transfer finished', `Your repeating transfer to ${p.recipient?.maskedName || 'your recipient'} reached its end date.`, schedData(s, p));
  }
}
/** Background job: reminders one day before a scheduled bill. */
export function remindSchedules() {
  for (const s of all("SELECT * FROM scheduled_payments WHERE status = 'active' AND kind IN ('bill','transfer') AND next_run_at BETWEEN ? AND ?", now() + 23 * 3600e3, now() + 24 * 3600e3)) {
    const k = 'remind:' + s.id + ':' + s.next_run_at;
    if (one('SELECT key FROM meta WHERE key = ?', k)) continue;
    insert('meta', { key: k, value: '1' });
    const p = json(s.payload);
    if (s.kind === 'transfer') { notify(s.user_id, 'reminder', 'Transfer goes out tomorrow', `${fmt(s.amount_minor)} to ${p.recipient?.maskedName} will be sent automatically tomorrow. Keep enough balance in your account.`, schedData(s, p)); continue; }
    const b = one('SELECT name FROM billers WHERE id = ?', p.billerId);
    notify(s.user_id, 'reminder', 'Bill due tomorrow', `${fmt(s.amount_minor)} to ${b?.name} will be paid automatically tomorrow. Keep enough balance in your account.`, schedData(s, p));
  }
}

// ----- QR -------------------------------------------------------------------------------
export function myQr(user, { amountMinor, note } = {}) {
  const acc = primaryAccount(user.id);
  const p = one('SELECT first_name, last_name, city FROM customer_profiles WHERE user_id = ?', user.id);
  const name = `${p.first_name} ${p.last_name[0]}.`;
  if (!amountMinor) return { payload: QR.encode({ kind: 'p2p', accountRef: acc.account_number, name, city: p.city || 'Manila' }), name, accountMasked: maskAcct(acc.account_number) };
  const reqId = id('pr_');
  // The QR reference is the full request id (23 characters, within the 25 allowed), so a payment
  // maps to exactly one request row.
  const payload = QR.encode({ kind: 'p2p', accountRef: acc.account_number, name, city: p.city || 'Manila', amountMinor, reference: reqId });
  insert('payment_requests', { id: reqId, user_id: user.id, account_id: acc.id, amount_minor: amountMinor, note: str(note, 60) || null, qr_payload: payload, status: 'open', paid_transaction_id: null, created_at: now() });
  return { payload, name, accountMasked: maskAcct(acc.account_number), requestId: reqId, amountMinor };
}
export const paymentRequests = userId => {
  syncPaymentRequests();
  return all('SELECT id, amount_minor amountMinor, note, status, created_at createdAt, qr_payload payload FROM payment_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', userId);
};

// ----- QR payment requests -------------------------------------------------------------------
// One-time requests: open -> paid (or expired after QR_REQ_TTL). A payment held for fraud review stays
// linked (paid_transaction_id with status 'open') so the request can't be paid twice meanwhile;
// syncPaymentRequests() marks it paid when that payment completes, or unlinks it if it fails.
const QR_REQ_TTL = 7 * 864e5;
const REQ_CLOSED = { paid: 'This payment request was already paid.', cancelled: 'This payment request was cancelled.', expired: 'This payment request expired. Ask for a new QR code.' };
export function syncPaymentRequests() {
  for (const r of all("SELECT pr.id, t.status tx_status FROM payment_requests pr JOIN transactions t ON t.id = pr.paid_transaction_id WHERE pr.status = 'open'")) {
    if (r.tx_status === 'completed') run("UPDATE payment_requests SET status = 'paid' WHERE id = ? AND status = 'open'", r.id);
    else if (['failed', 'cancelled', 'reversed'].includes(r.tx_status)) run("UPDATE payment_requests SET paid_transaction_id = NULL WHERE id = ? AND status = 'open'", r.id);
  }
  run("UPDATE payment_requests SET status = 'expired' WHERE status = 'open' AND paid_transaction_id IS NULL AND created_at < ?", now() - QR_REQ_TTL);
}
/** The request behind a scanned QR: by its reference (the request id), or by the exact payload for
 *  requests created before references carried the full id. */
const requestFor = (d, payload) => d.reference && (one('SELECT * FROM payment_requests WHERE id = ?', d.reference) || one('SELECT * FROM payment_requests WHERE qr_payload = ?', String(payload || '').trim()));
function assertRequestPayable(req) {
  if (req.status !== 'open') throw bad('request_closed', REQ_CLOSED[req.status] || 'This payment request is closed.');
  if (req.paid_transaction_id) throw bad('payment_in_review', 'A payment for this request is being checked. It updates once that finishes.');
}

/** Parses and validates a scanned / uploaded QR and identifies the recipient. */
export function resolveQr(userId, payload) {
  const r = QR.parse(payload);
  if (!r.ok) throw bad('invalid_qr', r.error);
  const d = r.data;
  if (d.kind === 'merchant') {
    const m = merchantByRef(d.accountRef);
    if (!m) throw bad('invalid_qr', 'This merchant is not registered for QR payments.');
    return { kind: 'merchant', feeMinor: feeFor('qr'), name: m.name, city: m.city, category: m.category, amountMinor: d.amountMinor, fixedAmount: !!d.amountMinor, reference: d.reference, accountRef: d.accountRef };
  }
  const acc = byNumber(d.accountRef);
  if (!acc || acc.status === 'closed') throw bad('invalid_qr', 'The account in this QR code is not available.');
  if (acc.user_id === userId) throw bad('own_qr', "That's your own QR code. Share it with someone who wants to pay you.");
  const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', acc.user_id);
  let req = requestFor(d, payload);
  if (req) {
    syncPaymentRequests();
    req = one('SELECT * FROM payment_requests WHERE id = ?', req.id);
    assertRequestPayable(req);
    if (req.account_id !== acc.id) throw bad('invalid_qr', 'This payment request does not match the account in the QR code.');
  }
  // A request fixes the amount from its own row, not from what the QR text says.
  const amountMinor = req ? req.amount_minor : d.amountMinor;
  return { kind: 'p2p', feeMinor: feeFor('qr'), name: `${p.first_name} ${p.last_name[0]}.`, accountMasked: maskAcct(acc.account_number), amountMinor, fixedAmount: !!amountMinor, reference: d.reference, accountRef: d.accountRef, requestId: req?.id || null, note: req?.note || null };
}

/** Merchant-presented static QR (sandbox merchants). */
export const __qr = m => QR.encode({ kind: 'merchant', accountRef: m.account_ref, name: m.name, city: m.city, mcc: m.mcc });

export function payQr({ user, session, accountId, payload, amountMinor, idempotencyKey, note }) {
  const info = resolveQr(user.id, payload);
  if (info.fixedAmount && amountMinor !== info.amountMinor) throw bad('amount_fixed', 'This QR code has a fixed amount.');
  const source = owned(user.id, accountId);
  if (info.kind === 'merchant') {
    const m = merchantByRef(info.accountRef);
    return sendMoney({ user, session, source, type: 'qr_payment', rail: 'qrph', category: m.category, amountMinor, feeMinor: feeFor('qr'),
      counterpartyName: m.name, counterpartyKey: 'merchant:' + m.account_ref, creditCode: 'MERCHANT_PAYABLE', idempotencyKey, note,
      metadata: { merchantId: m.id, qrReference: info.reference } });
  }
  // A payment request pays exactly its own amount into its own account; one QR pays once.
  const req = info.requestId && one('SELECT * FROM payment_requests WHERE id = ?', info.requestId);
  const dest = req ? one('SELECT * FROM bank_accounts WHERE id = ?', req.account_id) : byNumber(info.accountRef);
  const owner = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', dest.user_id);
  return tx(() => {
    if (req) assertRequestPayable(one('SELECT * FROM payment_requests WHERE id = ?', req.id));
    const t = sendMoney({ user, session, source, dest, type: 'qr_payment', rail: 'qrph', category: 'transfer', amountMinor, feeMinor: feeFor('qr'),
      counterpartyName: info.name, screeningName: owner ? `${owner.first_name} ${owner.last_name}` : info.name, counterpartyKey: dest.account_number, idempotencyKey, note,
      allowDuplicate: !!req, // each request is its own obligation, even for the same amount
      metadata: { qrReference: info.reference, paymentRequestId: req?.id } });
    if (req && !t.replayed) {
      if (t.status === 'completed') run("UPDATE payment_requests SET status = 'paid', paid_transaction_id = ? WHERE id = ? AND status = 'open'", t.id, req.id);
      else if (!['failed', 'cancelled'].includes(t.status)) run("UPDATE payment_requests SET paid_transaction_id = ? WHERE id = ? AND status = 'open'", t.id, req.id); // held: settled by syncPaymentRequests
    }
    return t;
  });
}

// ----- cash in / cash out ------------------------------------------------------------------
export const cashInMethods = () => [
  { code: 'linked_bank', name: 'Linked bank account', detail: 'InstaPay pull · instant · free', icon: 'i-bank', feeMinor: feeFor('cash_in_bank') },
  { code: 'otc', name: 'Over the counter', detail: 'Partner stores and remittance centers', icon: 'i-cash-in', feeMinor: feeFor('cash_in_otc') },
  { code: 'transfer_in', name: 'Bank transfer to your account', detail: 'Send from any bank via InstaPay or PESONet', icon: 'i-receive', feeMinor: 0 }
];
export const cashOutMethods = () => [
  { code: 'bank', name: 'To a bank or e-wallet', detail: 'InstaPay · instant', icon: 'i-bank', feeMinor: feeFor('cash_out_bank') },
  { code: 'otc', name: 'Cash pickup', detail: 'Claim at partner outlets with a code', icon: 'i-cash-out', feeMinor: feeFor('cash_out_otc') }
];
export { cashAgents, BANKS };

export const linkedAccounts = userId => all('SELECT id, bank_code bankCode, bank_name bankName, account_name accountName, account_number_masked numberMasked FROM linked_bank_accounts WHERE user_id = ? AND removed_at IS NULL', userId);

export function cashIn({ user, method, accountId, amountMinor, linkedId, idempotencyKey }) {
  const dest = owned(user.id, accountId);
  if (amountMinor < 10_000) throw bad('min_amount', 'The minimum cash in is ₱100.');
  if (amountMinor > 10_000_000) throw bad('max_amount', 'The maximum cash in per transaction is ₱100,000.');
  if (method === 'linked_bank') {
    const l = one('SELECT * FROM linked_bank_accounts WHERE id = ? AND user_id = ? AND removed_at IS NULL', linkedId, user.id);
    if (!l) throw bad('linked_required', 'Choose a linked bank account.');
    // A replay of the same request is answered by receiveMoney; only a new pull counts against today's limit.
    if (!idempotencyKey || !one('SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?', user.id, idempotencyKey)) checkChannel(user.id, 'cash_in', amountMinor);
    return receiveMoney({ user, dest, type: 'cash_in', rail: 'instapay', category: 'cash_in', amountMinor, feeMinor: feeFor('cash_in_bank'), debitCode: 'SETTLEMENT', counterpartyName: l.bank_name, counterpartyKey: l.account_number_masked, idempotencyKey });
  }
  if (method === 'otc') {
    const code = String(randomInt(1e9, 1e10)); // works like cash at the counter: unpredictable (CSPRNG)
    return receiveMoney({ user, dest, type: 'cash_in', rail: 'otc', category: 'cash_in', amountMinor, feeMinor: feeFor('cash_in_otc'), counterpartyName: 'Over the counter', counterpartyKey: 'otc:' + code, status: 'pending', idempotencyKey, metadata: { payCode: code, expiresAt: now() + 48 * 3600e3 } });
  }
  throw bad('method', 'Choose a cash in method.');
}
/** Sandbox stand-in for the agent network callback confirming payment at the counter. */
export function confirmOtcCashIn(userId, txId) {
  const t = one("SELECT * FROM transactions WHERE id = ? AND user_id = ? AND type = 'cash_in' AND rail = 'otc'", txId, userId);
  if (!t) throw notFound('Cash in');
  return completeIncoming(txId, 'CLEARING_CASH');
}

export function cashOut({ user, session, method, accountId, amountMinor, bankCode, accountNumber, accountName, idempotencyKey }) {
  const source = owned(user.id, accountId);
  if (amountMinor < 10_000) throw bad('min_amount', 'The minimum cash out is ₱100.');
  if (method === 'otc') {
    if (amountMinor % 10_000) throw bad('multiple_100', 'Cash pickup amounts must be in multiples of ₱100.');
    const code = String(randomInt(1e5, 1e6)) + '-' + String(randomInt(1e3, 1e4)); // a claim code is cash: CSPRNG
    return sendMoney({ user, session, source, type: 'cash_out', rail: 'otc', category: 'cash_out', amountMinor, feeMinor: feeFor('cash_out_otc'),
      counterpartyName: 'Cash pickup', counterpartyKey: 'otc:' + code, creditCode: 'CLEARING_CASH', idempotencyKey,
      metadata: { claimCode: code, expiresAt: now() + 72 * 3600e3 } });
  }
  if (method === 'bank') {
    if (!BANKS.find(b => b.code === bankCode)) throw bad('bank', 'Choose a bank.');
    // The receiving bank confirms the account holder; that name (not one the customer types) is
    // shown on the receipt and screened against the watchlist.
    const q = nameInquiry(bankCode, String(accountNumber || ''));
    if (!q.ok) throw bad('recipient_not_found', q.error);
    // Settles over InstaPay but counts against the customer's Cash out limit (not the InstaPay one).
    return sendMoney({ user, session, source, type: 'cash_out', rail: 'instapay', limitRail: 'cash_out_bank', category: 'cash_out', amountMinor, feeMinor: feeFor('cash_out_bank'),
      counterpartyName: q.maskedName, screeningName: q.fullName, counterpartyKey: accountNumber, external: 'instapay', idempotencyKey,
      metadata: { bankCode } });
  }
  throw bad('method', 'Choose a cash out method.');
}
