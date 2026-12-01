// Savings & interest engine: goals (each backed by its own goal account), add / withdraw
// funds, automatic deposits, daily interest accrual with 20% final withholding tax, progress.
import { one, all, insert, update, run, tx } from '../db/index.js';
import { id, now, ymd, bad, notFound, forbidden, str, AppError, manilaDay } from '../lib/util.js';
import { openAccount, owned, primaryAccount, view as accountView } from './accounts.js';
import { sendMoney, receiveMoney } from './transactions.js';
import { balance, sys } from './ledger.js';
import { schedule, setScheduleStatus } from './payments.js';
import { config } from '../config.js';

const ICONS = ['i-target', 'i-gift', 'i-home', 'i-globe', 'i-card', 'i-wallet', 'i-shield', 'i-phone'];

export function goalView(g) {
  const acc = one('SELECT * FROM bank_accounts WHERE id = ?', g.account_id);
  const saved = balance(acc.ledger_account_id);
  const sch = g.auto_schedule_id && one("SELECT amount_minor, frequency, next_run_at, status FROM scheduled_payments WHERE id = ?", g.auto_schedule_id);
  const interest = one("SELECT COALESCE(SUM(net_minor),0) s FROM interest_records WHERE account_id = ?", g.account_id).s;
  return {
    id: g.id, name: g.name, icon: g.icon, targetMinor: g.target_minor, targetDate: g.target_date, status: g.status,
    savedMinor: saved, progressPct: Math.min(100, Math.round(saved / g.target_minor * 100)), accountId: g.account_id,
    accountNumber: acc.account_number, interestEarnedMinor: interest, rateBps: acc.interest_rate_bps,
    auto: sch && sch.status === 'active' ? { amountMinor: sch.amount_minor, frequency: sch.frequency, nextRunAt: sch.next_run_at } : null,
    createdAt: g.created_at
  };
}
export const goals = userId => all("SELECT * FROM savings_goals WHERE user_id = ? AND status != 'closed' ORDER BY created_at", userId).map(goalView);
export function ownedGoal(userId, goalId) {
  const g = one('SELECT * FROM savings_goals WHERE id = ?', goalId);
  if (!g || g.status === 'closed') throw notFound('Goal');
  if (g.user_id !== userId) throw forbidden();
  return g;
}

export function overview(userId) {
  // Time-deposit accounts (type 'goal' internally) are locked money at their own rate: they are
  // not part of "Total saved" (savings rate), and are reported separately as lockedMinor (audit L32).
  const accts = all("SELECT * FROM bank_accounts WHERE user_id = ? AND type IN ('savings','goal') AND status != 'closed' AND id NOT IN (SELECT account_id FROM time_deposits)", userId);
  const total = accts.reduce((s, a) => s + balance(a.ledger_account_id), 0);
  const locked = all("SELECT b.ledger_account_id FROM time_deposits t JOIN bank_accounts b ON b.id = t.account_id WHERE t.user_id = ? AND t.status = 'active'", userId)
    .reduce((s, a) => s + balance(a.ledger_account_id), 0);
  const interest = one(`SELECT COALESCE(SUM(gross_minor),0) g, COALESCE(SUM(tax_minor),0) t, COALESCE(SUM(net_minor),0) n FROM interest_records WHERE account_id IN (${accts.map(() => '?').join(',') || "''"})`, ...accts.map(a => a.id));
  const savings = accts.find(a => a.type === 'savings');
  return { totalMinor: total, lockedMinor: locked, rateBps: config.savings.rateBps, taxBps: config.savings.withholdingTaxBps, interest: { grossMinor: interest.g, taxMinor: interest.t, netMinor: interest.n }, savingsAccount: savings ? accountView(savings) : null, goals: goals(userId) };
}

export function createGoal(user, { name, targetMinor, targetDate, icon }) {
  const n = str(name, 40);
  if (!n) throw bad('name', 'Give your goal a name.');
  if (!Number.isSafeInteger(targetMinor) || targetMinor < 10_000) throw bad('target', 'Set a target of at least ₱100.');
  if (targetDate && (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || new Date(targetDate) < new Date(ymd()))) throw bad('date', 'Choose a target date in the future.');
  if (one("SELECT COUNT(*) n FROM savings_goals WHERE user_id = ? AND status = 'active'", user.id).n >= 10) throw bad('too_many', 'You can have up to 10 active goals.');
  return tx(() => {
    const acc = openAccount(user.id, 'goal', n);
    const g = { id: id('sg_'), user_id: user.id, account_id: acc.id, name: n, icon: ICONS.includes(icon) ? icon : 'i-target', target_minor: targetMinor, target_date: targetDate || null, auto_schedule_id: null, status: 'active', created_at: now() };
    insert('savings_goals', g);
    return goalView(g);
  });
}

export function updateGoal(user, goalId, { name, targetMinor, targetDate }) {
  const g = ownedGoal(user.id, goalId);
  const patch = {};
  if (name !== undefined) { patch.name = str(name, 40); if (!patch.name) throw bad('name', 'Give your goal a name.'); update('bank_accounts', g.account_id, { nickname: patch.name }); }
  if (targetMinor !== undefined) { if (!Number.isSafeInteger(targetMinor) || targetMinor < 10_000) throw bad('target', 'Set a target of at least ₱100.'); patch.target_minor = targetMinor; }
  if (targetDate !== undefined) {
    // An unchanged target date may be in the past (the goal is overdue): other fields can still be
    // edited. Only a new date has to be today or later (audit M17).
    if (targetDate && targetDate !== g.target_date && (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || new Date(targetDate) < new Date(ymd()))) throw bad('date', 'Choose a target date in the future.');
    patch.target_date = targetDate || null;
  }
  // Reached / not reached follows the (possibly new) target (audit L17).
  if (patch.target_minor !== undefined && ['active', 'completed'].includes(g.status)) {
    const saved = balance(one('SELECT ledger_account_id FROM bank_accounts WHERE id = ?', g.account_id).ledger_account_id);
    patch.status = saved >= patch.target_minor ? 'completed' : 'active';
  }
  update('savings_goals', g.id, patch);
  return goalView(one('SELECT * FROM savings_goals WHERE id = ?', g.id));
}

export function addFunds(user, goalId, amountMinor, idempotencyKey, fromAccountId, session) {
  const g = ownedGoal(user.id, goalId);
  const source = fromAccountId ? owned(user.id, fromAccountId) : primaryAccount(user.id);
  const dest = one('SELECT * FROM bank_accounts WHERE id = ?', g.account_id);
  const t = sendMoney({ user, session, source, dest, type: 'savings_deposit', rail: 'own', category: 'savings', amountMinor, counterpartyName: g.name, counterpartyKey: dest.account_number, idempotencyKey, skipRisk: true, skipLimits: true });
  const v = goalView(one('SELECT * FROM savings_goals WHERE id = ?', g.id));
  if (v.savedMinor >= g.target_minor && g.status === 'active') update('savings_goals', g.id, { status: 'completed' });
  return t;
}
export const goalDeposit = (user, goalId, amountMinor, key) => addFunds(user, goalId, amountMinor, key);

export function withdraw(user, goalId, amountMinor, idempotencyKey, toAccountId, session) {
  const g = ownedGoal(user.id, goalId);
  const source = one('SELECT * FROM bank_accounts WHERE id = ?', g.account_id);
  const dest = toAccountId ? owned(user.id, toAccountId) : primaryAccount(user.id);
  const t = sendMoney({ user, session, source, dest, type: 'savings_withdrawal', rail: 'own', category: 'savings', amountMinor, counterpartyName: dest.nickname, counterpartyKey: dest.account_number, idempotencyKey, skipRisk: true, skipLimits: true });
  if (g.status === 'completed' && balance(source.ledger_account_id) < g.target_minor) update('savings_goals', g.id, { status: 'active' });
  return t;
}

/** authorizeEnable: called once the new auto-save is valid and before anything changes (PIN /
 *  biometric check by the route); turning auto-save off does not call it. */
export function setAuto(user, goalId, { amountMinor, frequency, enabled }, authorizeEnable = () => {}) {
  const g = ownedGoal(user.id, goalId);
  // Validate the new auto-save first: a rejected change must leave the current one running.
  if (enabled) {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 10_000) throw bad('amount', 'Auto-save at least ₱100 each time.');
    if (!['weekly', 'monthly'].includes(frequency)) throw bad('frequency', 'Choose weekly or monthly.');
    authorizeEnable();
  }
  tx(() => {
    const startAt = now() + (frequency === 'weekly' ? 7 : 30) * 864e5;
    const sid = enabled ? schedule(user.id, { kind: 'goal_deposit', payload: { goalId: g.id, anchorDay: manilaDay(startAt) }, amountMinor, frequency, startAt }) : null;
    if (g.auto_schedule_id) run("UPDATE scheduled_payments SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status IN ('active','paused')", g.auto_schedule_id, user.id);
    update('savings_goals', g.id, { auto_schedule_id: sid });
  });
  return goalView(one('SELECT * FROM savings_goals WHERE id = ?', g.id));
}

export function closeGoal(user, goalId, session) {
  const g = ownedGoal(user.id, goalId);
  const acc = one('SELECT * FROM bank_accounts WHERE id = ?', g.account_id);
  const bal = balance(acc.ledger_account_id);
  if (bal > 0) withdraw(user, goalId, bal, 'close:' + g.id, null, session);
  if (g.auto_schedule_id) setScheduleStatus(user.id, g.auto_schedule_id, 'cancelled');
  update('savings_goals', g.id, { status: 'closed' });
  update('bank_accounts', acc.id, { status: 'closed', closed_at: now() });
}

/**
 * Daily interest accrual (actual/365). Idempotent per account per day via UNIQUE(account_id, period_date).
 * Gross interest is an expense of the bank; 20% final tax is withheld to TAX_PAYABLE.
 */
export function accrueInterest(day = ymd()) {
  let n = 0;
  const failed = [];
  for (const a of all("SELECT * FROM bank_accounts WHERE type IN ('savings','goal') AND status = 'active' AND interest_rate_bps > 0")) {
    if (one('SELECT id FROM interest_records WHERE account_id = ? AND period_date = ?', a.id, day)) continue;
    // One account's problem must not stop the others; the credit and its record commit together.
    try { tx(() => accrueOne(a, day)); n++; } catch (e) { failed.push(a.id + ': ' + e.message); }
  }
  // Throwing keeps the daily job unmarked so it is retried; accounts already done are skipped then.
  if (failed.length) throw new Error(`interest accrual failed for ${failed.length} account(s): ${failed.slice(0, 3).join('; ')}`);
  return n;
}
function accrueOne(a, day) {
  const bal = balance(a.ledger_account_id);
  const gross = Math.floor(bal * a.interest_rate_bps / 10000 / 365);
  const tax = Math.floor(gross * config.savings.withholdingTaxBps / 10000);
  const net = gross - tax;
  let txId = null;
  if (net > 0) {
    const user = one('SELECT * FROM users WHERE id = ?', a.user_id);
    txId = receiveMoney({ user, dest: a, type: 'interest', rail: 'internal', category: 'interest', amountMinor: gross, counterpartyName: 'Interest earned', idempotencyKey: `interest:${a.id}:${day}`,
      metadata: { grossMinor: gross, taxMinor: tax }, lines: [
        { account: sys('INTEREST_EXPENSE'), debit: gross },
        { account: a.ledger_account_id, credit: net },
        { account: sys('TAX_PAYABLE'), credit: tax }
      ] }).id;
    if (tax) update('transactions', txId, { fee_minor: tax });
  }
  insert('interest_records', { id: id('ir_'), account_id: a.id, period_date: day, rate_bps: a.interest_rate_bps, balance_minor: bal, gross_minor: gross, tax_minor: tax, net_minor: net, transaction_id: txId, created_at: now() });
}
export function interestRecords(userId, accountId) {
  const a = owned(userId, accountId);
  if (a.type === 'checking') throw new AppError(422, 'no_interest', 'This account does not earn interest.');
  return all('SELECT period_date periodDate, rate_bps rateBps, balance_minor balanceMinor, gross_minor grossMinor, tax_minor taxMinor, net_minor netMinor FROM interest_records WHERE account_id = ? ORDER BY period_date DESC LIMIT 90', a.id);
}
