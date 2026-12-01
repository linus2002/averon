// Time deposit engine: fixed-term placements at a higher rate than regular savings.
// Money moves into a dedicated locked account (no top-ups, no withdrawals). At maturity the
// interest (actual/365, 20% final withholding tax) is credited and everything is paid out to the
// chosen account. Breaking early returns the principal only; earned interest is forfeited.
import { one, all, insert, update, tx } from '../db/index.js';
import { id, now, bad, notFound, forbidden, fmt, AppError } from '../lib/util.js';
import { openAccount, owned, setStatus } from './accounts.js';
import { sendMoney, receiveMoney } from './transactions.js';
import { balance, sys } from './ledger.js';
import { notify } from './notifications.js';
import { audit, log } from './audit.js';
import { config } from '../config.js';

const C = () => config.timeDeposits;
const LOCK_REASON = 'Time deposit: locked until maturity';
const DAY = 864e5;

/** Maturity date: same day of month `months` later (last day of a shorter month). */
export function maturityDate(openedAt, months) {
  const d = new Date(openedAt), day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d.getTime();
}
/** Interest for a placement: actual/365 on the principal, 20% final tax withheld. */
export function interestFor(principalMinor, rateBps, openedAt, maturesAt) {
  const days = Math.round((maturesAt - openedAt) / DAY);
  const gross = Math.floor(principalMinor * rateBps * days / 10000 / 365);
  const tax = Math.floor(gross * config.savings.withholdingTaxBps / 10000);
  return { days, grossMinor: gross, taxMinor: tax, netMinor: gross - tax };
}

export const products = () => ({
  minMinor: C().minMinor, maxMinor: C().maxMinor, taxBps: config.savings.withholdingTaxBps, savingsRateBps: config.savings.rateBps,
  terms: Object.entries(C().terms).map(([m, bps]) => ({ months: +m, rateBps: bps }))
});

export function estimate(amountMinor, months, at = now()) {
  const rateBps = C().terms[months];
  if (!rateBps) throw bad('term', 'Choose a term.');
  const maturesAt = maturityDate(at, months);
  return { months, rateBps, principalMinor: amountMinor, maturesAt, ...interestFor(amountMinor, rateBps, at, maturesAt), totalAtMaturityMinor: amountMinor + interestFor(amountMinor, rateBps, at, maturesAt).netMinor };
}

export function view(td) {
  const est = interestFor(td.principal_minor, td.rate_bps, td.opened_at, td.matures_at);
  const acc = one('SELECT account_number, nickname FROM bank_accounts WHERE id = ?', td.account_id);
  const pay = one('SELECT nickname, account_number FROM bank_accounts WHERE id = ?', td.payout_account_id);
  const elapsed = Math.min(1, Math.max(0, (now() - td.opened_at) / (td.matures_at - td.opened_at)));
  return {
    id: td.id, status: td.status, termMonths: td.term_months, rateBps: td.rate_bps, principalMinor: td.principal_minor,
    openedAt: td.opened_at, maturesAt: td.matures_at, closedAt: td.closed_at, daysLeft: Math.max(0, Math.ceil((td.matures_at - now()) / DAY)), progressPct: Math.round(elapsed * 100),
    accountId: td.account_id, accountNumber: acc?.account_number, name: acc?.nickname,
    payoutAccount: pay ? { id: td.payout_account_id, nickname: pay.nickname, last4: pay.account_number.slice(-4) } : null,
    expected: { grossMinor: est.grossMinor, taxMinor: est.taxMinor, netMinor: est.netMinor, totalMinor: td.principal_minor + est.netMinor },
    paid: td.status === 'matured' ? { grossMinor: td.gross_interest_minor, taxMinor: td.tax_minor, netMinor: td.net_interest_minor } : null,
    placementTransactionId: td.placement_transaction_id, payoutTransactionId: td.payout_transaction_id
  };
}
export const list = userId => all("SELECT * FROM time_deposits WHERE user_id = ? ORDER BY status = 'active' DESC, matures_at", userId).map(view);
export function ownedDeposit(userId, tdId) {
  const td = one('SELECT * FROM time_deposits WHERE id = ?', tdId);
  if (!td) throw notFound('Time deposit');
  if (td.user_id !== userId) throw forbidden();
  return td;
}
/** True while an account holds a running time deposit (blocks top-ups and transfers out). */
export const isLocked = accountId => !!one("SELECT 1 FROM time_deposits WHERE account_id = ? AND status = 'active'", accountId);

export function open(user, { sourceAccountId, payoutAccountId, amountMinor, months, idempotencyKey, session }) {
  const rateBps = C().terms[months];
  if (!rateBps) throw bad('term', 'Choose a term.');
  if (!Number.isSafeInteger(amountMinor) || amountMinor < C().minMinor) throw bad('amount', `The minimum is ${fmt(C().minMinor)}.`);
  if (amountMinor > C().maxMinor) throw bad('amount', `The maximum per deposit is ${fmt(C().maxMinor)}.`);
  const source = owned(user.id, sourceAccountId);
  const payout = owned(user.id, payoutAccountId || sourceAccountId);
  if (source.type === 'goal' || payout.type === 'goal') throw bad('account', 'Use your main or savings account.');
  if (payout.status === 'closed') throw bad('account', 'Choose an open account for the payout.');
  if (one("SELECT COUNT(*) n FROM time_deposits WHERE user_id = ? AND status = 'active'", user.id).n >= 10) throw bad('too_many', 'You can have up to 10 running time deposits.');
  const prior = idempotencyKey && one("SELECT t.* FROM transactions t WHERE t.user_id = ? AND t.idempotency_key = ?", user.id, idempotencyKey);
  if (prior && prior.amount_minor !== amountMinor) throw new AppError(409, 'idempotency_conflict', 'This request key was already used for a different payment.');
  if (prior) { const td = one('SELECT * FROM time_deposits WHERE placement_transaction_id = ?', prior.id); if (td) return view(td); }
  return tx(() => {
    const openedAt = now();
    const acc = openAccount(user.id, 'goal', `Time deposit · ${months} month${months > 1 ? 's' : ''}`);
    update('bank_accounts', acc.id, { interest_rate_bps: 0 }); // daily savings interest does not apply
    const t = sendMoney({ user, session, source, dest: one('SELECT * FROM bank_accounts WHERE id = ?', acc.id), type: 'time_deposit', rail: 'own', category: 'savings', amountMinor,
      counterpartyName: `Time deposit · ${months} mo`, counterpartyKey: acc.account_number, idempotencyKey, skipRisk: true, skipLimits: true, metadata: { termMonths: months, rateBps } });
    setStatus(acc.id, 'restricted', LOCK_REASON, LOCK_REASON);
    const td = { id: id('td_'), user_id: user.id, account_id: acc.id, payout_account_id: payout.id, principal_minor: amountMinor, term_months: months, rate_bps: rateBps,
      opened_at: openedAt, matures_at: maturityDate(openedAt, months), status: 'active', gross_interest_minor: null, tax_minor: null, net_interest_minor: null,
      placement_transaction_id: t.id, payout_transaction_id: null, closed_at: null };
    insert('time_deposits', td);
    audit('user', user.id, 'time_deposit.opened', { targetType: 'time_deposit', targetId: td.id, details: { amountMinor, months, rateBps } });
    notify(user.id, 'transaction', 'Time deposit opened', `${fmt(amountMinor)} for ${months} month${months > 1 ? 's' : ''} at ${(rateBps / 100).toFixed(2)}% p.a. Matures ${new Date(td.matures_at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })}.`);
    return view(td);
  });
}

/** True when staff froze or restricted the deposit account (fraud hold etc.), i.e. its status is
 *  anything other than the deposit's own lock. Payouts wait; staff status is never overridden. */
export const heldByStaff = acc => !(acc.status === 'restricted' && acc.restriction_reason === LOCK_REASON);
export { LOCK_REASON };

/** Pays out a deposit: interest (when matured) is credited, then the full balance moves to the payout account. */
function settle(td, { early, session }) {
  const user = one('SELECT * FROM users WHERE id = ?', td.user_id);
  return tx(() => {
    const fresh = one('SELECT * FROM time_deposits WHERE id = ?', td.id);
    if (fresh.status !== 'active') throw bad('not_active', 'This time deposit is already closed.');
    if (heldByStaff(one('SELECT * FROM bank_accounts WHERE id = ?', td.account_id)))
      throw new AppError(423, 'account_on_hold', 'This time deposit is on hold. Contact support to release it.');
    let payout = one('SELECT * FROM bank_accounts WHERE id = ?', td.payout_account_id);
    if (!payout || payout.status === 'closed') payout = one("SELECT * FROM bank_accounts WHERE user_id = ? AND is_primary = 1 AND status != 'closed'", td.user_id);
    if (!payout) throw bad('no_payout_account', 'There is no open account to pay this time deposit into.');
    update('time_deposits', td.id, { status: early ? 'broken' : 'matured' }); // unlocks the account for the moves below
    setStatus(td.account_id, 'active', null);
    let acc = one('SELECT * FROM bank_accounts WHERE id = ?', td.account_id);
    let interest = { grossMinor: 0, taxMinor: 0, netMinor: 0 };
    if (!early) {
      // Interest is paid on what is actually still in the deposit, never more than the principal.
      interest = interestFor(Math.min(td.principal_minor, Math.max(0, balance(acc.ledger_account_id))), td.rate_bps, td.opened_at, td.matures_at);
      if (interest.netMinor > 0) {
        const it = receiveMoney({ user, dest: acc, type: 'interest', rail: 'internal', category: 'interest', amountMinor: interest.grossMinor, counterpartyName: 'Time deposit interest',
          idempotencyKey: `td:interest:${td.id}`, metadata: { timeDepositId: td.id, grossMinor: interest.grossMinor, taxMinor: interest.taxMinor },
          lines: [{ account: sys('INTEREST_EXPENSE'), debit: interest.grossMinor }, { account: acc.ledger_account_id, credit: interest.netMinor }, ...(interest.taxMinor ? [{ account: sys('TAX_PAYABLE'), credit: interest.taxMinor }] : [])] });
        if (interest.taxMinor) update('transactions', it.id, { fee_minor: interest.taxMinor });
      }
    }
    acc = one('SELECT * FROM bank_accounts WHERE id = ?', td.account_id);
    const amount = balance(acc.ledger_account_id);
    const p = amount > 0 ? sendMoney({ user, session, source: acc, dest: payout, type: 'time_deposit_payout', rail: 'own', category: 'savings', amountMinor: amount,
      counterpartyName: payout.nickname, counterpartyKey: payout.account_number, idempotencyKey: `td:payout:${td.id}`, skipRisk: true, skipLimits: true, metadata: { timeDepositId: td.id, early } }) : null;
    setStatus(td.account_id, 'closed', null);
    // payout_account_id records where the money actually went (Main when the chosen account had closed).
    update('time_deposits', td.id, { payout_account_id: payout.id, gross_interest_minor: interest.grossMinor, tax_minor: interest.taxMinor, net_interest_minor: interest.netMinor, payout_transaction_id: p?.id || null, closed_at: now() });
    audit(early ? 'user' : 'system', early ? td.user_id : null, early ? 'time_deposit.broken' : 'time_deposit.matured', { targetType: 'time_deposit', targetId: td.id, details: { amount, ...interest } });
    notify(td.user_id, 'transaction', early ? 'Time deposit closed early' : 'Time deposit matured',
      early ? `${fmt(amount)} was returned to ${payout.nickname}. Interest is not paid on early withdrawal.` : `${fmt(amount)} was paid to ${payout.nickname}, including ${fmt(interest.netMinor)} interest after tax.`);
    return view(one('SELECT * FROM time_deposits WHERE id = ?', td.id));
  });
}
export const breakEarly = (user, tdId, session) => settle(ownedDeposit(user.id, tdId), { early: true, session });

/** Background job: pays out every deposit that has reached its maturity date. */
export function processMaturities() {
  let n = 0;
  for (const td of all("SELECT * FROM time_deposits WHERE status = 'active' AND matures_at <= ?", now())) {
    // A deposit frozen by staff waits (quietly, no log every tick) and is paid once the hold is lifted.
    if (heldByStaff(one('SELECT * FROM bank_accounts WHERE id = ?', td.account_id))) continue;
    try { settle(td, { early: false }); n++; } catch (e) { log('error', 'time deposit payout failed', { id: td.id, error: e.message }); } // retried next tick
  }
  return n;
}
