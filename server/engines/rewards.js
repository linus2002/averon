// Rewards engine: points for everyday spending, cashback redemption.
// - Earn: `pointsPer100` point(s) per ₱100 on completed card, QR, bill and load payments made after
//   the programme started for the customer (no retroactive points).
//   Active customers are enrolled automatically by the rewards job (or on first opening Rewards).
// - Clawback: a reversed or refunded purchase removes the points it earned (once), never going below zero.
// - Redeem: points -> cashback into the customer's account, paid from REWARDS_EXPENSE in the ledger.
import { one, all, insert, tx } from '../db/index.js';
import { id, now, bad, fmt } from '../lib/util.js';
import { owned, primaryAccount } from './accounts.js';
import { receiveMoney } from './transactions.js';
import { sys } from './ledger.js';
import { notify } from './notifications.js';
import { config } from '../config.js';

const R = () => config.rewards;
const TYPE_LABEL = { card_purchase: 'Card', qr_payment: 'QR payment', bill_payment: 'Bills', mobile_load: 'Load' };

export const balanceOf = userId => one('SELECT COALESCE(SUM(points),0) p FROM reward_entries WHERE user_id = ?', userId).p;

/** Starts the programme for a customer (welcome bonus) the first time it is used. */
function enrol(userId) {
  if (one("SELECT 1 FROM reward_entries WHERE user_id = ? AND kind = 'bonus'", userId)) return;
  insert('reward_entries', { id: id('rw_'), user_id: userId, kind: 'bonus', points: R().welcomeBonus, source_transaction_id: null, cashback_transaction_id: null, description: 'Welcome bonus', created_at: now() });
}
const enrolledAt = userId => one("SELECT created_at FROM reward_entries WHERE user_id = ? AND kind = 'bonus'", userId)?.created_at;

/** Credits points for new eligible payments and removes points for reversed / refunded ones. Idempotent. */
export function sync(userId = null) {
  const types = R().earnTypes;
  // Every active customer is enrolled automatically (the background job runs this every few
  // seconds), so spending earns points whether or not they ever opened Rewards. enrol() gives the
  // welcome bonus only once.
  if (!userId) for (const u of all("SELECT id FROM users u WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM reward_entries r WHERE r.user_id = u.id AND r.kind = 'bonus')")) enrol(u.id);
  const users = userId ? [{ user_id: userId }] : all("SELECT DISTINCT user_id FROM reward_entries WHERE kind = 'bonus'");
  let n = 0;
  for (const { user_id } of users) {
    const since = enrolledAt(user_id);
    if (!since) continue;
    for (const t of all(`SELECT t.* FROM transactions t WHERE t.user_id = ? AND t.direction = 'debit' AND t.status = 'completed' AND t.created_at >= ?
        AND t.type IN (${types.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM reward_entries r WHERE r.kind = 'earn' AND r.source_transaction_id = t.id)`, user_id, since, ...types)) {
      const pts = Math.floor(t.amount_minor / 10_000) * R().pointsPer100;
      if (pts <= 0) continue;
      insert('reward_entries', { id: id('rw_'), user_id, kind: 'earn', points: pts, source_transaction_id: t.id, cashback_transaction_id: null, description: `${TYPE_LABEL[t.type] || 'Payment'} · ${t.counterparty_name || ''}`.trim(), created_at: now() });
      n++;
    }
    for (const e of all(`SELECT r.* , t.counterparty_name FROM reward_entries r JOIN transactions t ON t.id = r.source_transaction_id WHERE r.user_id = ? AND r.kind = 'earn'
        AND t.status IN ('reversed','refunded') AND NOT EXISTS (SELECT 1 FROM reward_entries c WHERE c.kind = 'clawback' AND c.source_transaction_id = r.source_transaction_id)`, user_id)) {
      // Never below zero: points already redeemed as cashback can't be taken back here, so only what
      // is left is removed and the shortfall is written on the entry (one clawback per purchase).
      const take = Math.min(e.points, Math.max(0, balanceOf(user_id)));
      const short = e.points - take;
      insert('reward_entries', { id: id('rw_'), user_id, kind: 'clawback', points: take ? -take : 0, source_transaction_id: e.source_transaction_id, cashback_transaction_id: null,
        description: `Returned purchase · ${e.counterparty_name || ''}`.trim() + (short ? ` (${short} point${short > 1 ? 's' : ''} already redeemed, not taken back)` : ''), created_at: now() });
      n++;
    }
  }
  return n;
}

export function summary(userId) {
  enrol(userId);
  sync(userId);
  const pts = balanceOf(userId);
  const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
  return {
    points: pts, valueMinor: pts * R().pointValueMinor, pointValueMinor: R().pointValueMinor, minRedeem: R().minRedeem, pointsPer100: R().pointsPer100,
    earnedThisMonth: one("SELECT COALESCE(SUM(points),0) p FROM reward_entries WHERE user_id = ? AND kind = 'earn' AND created_at >= ?", userId, month.getTime()).p,
    cashbackTotalMinor: -one("SELECT COALESCE(SUM(points),0) p FROM reward_entries WHERE user_id = ? AND kind = 'redeem'", userId).p * R().pointValueMinor,
    earnOn: R().earnTypes.map(t => TYPE_LABEL[t] || t),
    history: all('SELECT id, kind, points, description, source_transaction_id sourceTransactionId, cashback_transaction_id cashbackTransactionId, created_at createdAt FROM reward_entries WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', userId)
  };
}

export function redeem(user, { points, accountId, idempotencyKey }) {
  enrol(user.id); sync(user.id);
  if (!Number.isSafeInteger(points) || points < R().minRedeem) throw bad('points', `Redeem at least ${R().minRedeem} points.`);
  const dest = accountId ? owned(user.id, accountId) : primaryAccount(user.id);
  if (!dest || dest.type === 'goal') throw bad('account', 'Choose your main or savings account.');
  const prior = idempotencyKey && one('SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', user.id, idempotencyKey);
  if (prior) return { cashbackMinor: prior.amount_minor, points: balanceOf(user.id), transactionId: prior.id, replayed: true };
  return tx(() => {
    if (balanceOf(user.id) < points) throw bad('not_enough_points', `You have ${balanceOf(user.id)} points.`);
    const cash = points * R().pointValueMinor;
    const t = receiveMoney({ user, dest, type: 'cashback', rail: 'internal', category: 'income', amountMinor: cash, counterpartyName: 'Rewards cashback',
      idempotencyKey: idempotencyKey || `rewards:${id('x')}`, metadata: { points }, lines: [{ account: sys('REWARDS_EXPENSE'), debit: cash }, { account: dest.ledger_account_id, credit: cash }] });
    insert('reward_entries', { id: id('rw_'), user_id: user.id, kind: 'redeem', points: -points, source_transaction_id: null, cashback_transaction_id: t.id, description: `Cashback to ${dest.nickname}`, created_at: now() });
    notify(user.id, 'transaction', 'Cashback received', `${points} points became ${fmt(cash)} in ${dest.nickname}.`);
    return { cashbackMinor: cash, points: balanceOf(user.id), transactionId: t.id };
  });
}
