// Background processing: rail settlement polling, KYC provider callbacks, scheduled and
// recurring payments, reminders, daily interest accrual and daily reconciliation.
import { one, insert, run } from './db/index.js';
import { ymd } from './lib/util.js';
import { settlePending } from './engines/transactions.js';
import { processDecisions } from './engines/kyc.js';
import { runSchedules, remindSchedules } from './engines/payments.js';
import { accrueInterest, goalDeposit } from './engines/savings.js';
import { reconcile } from './engines/reports.js';
import { processMaturities } from './engines/deposits.js';
import { expireOld as expireRequests, syncPaid as syncRequests } from './engines/requests.js';
import { syncPaymentRequests } from './engines/payments.js';
import { deliverApproved as deliverLoads } from './engines/load.js';
import { sync as syncRewards } from './engines/rewards.js';
import { purgeAbandonedSignups } from './engines/auth.js';
import { log } from './engines/audit.js';
import { config } from './config.js';

/** A failed daily job is retried at most this often (no retry storm every tick). */
export const DAILY_RETRY_MS = 5 * 60e3;
const lastTry = new Map();
/** Runs fn once per calendar day. The day is marked done only after fn succeeds, so a failure is
 *  retried (fn must be safe to re-run: accrueInterest skips accounts already accrued for the day). */
export function onceDaily(key, fn, at = Date.now()) {
  const k = `job:${key}:${ymd(at)}`;
  if (one('SELECT key FROM meta WHERE key = ?', k)) return false;
  if (at - (lastTry.get(k) ?? -Infinity) < DAILY_RETRY_MS) return false;
  lastTry.set(k, at);
  fn();
  insert('meta', { key: k, value: String(Date.now()) });
  lastTry.delete(k);
  return true;
}

export function tick() {
  const steps = [
    ['settlement', settlePending], ['kyc', processDecisions], ['schedules', () => runSchedules(goalDeposit)], ['reminders', remindSchedules], ['time-deposits', processMaturities],
    ['load', deliverLoads], ['requests', () => { syncRequests(); expireRequests(); syncPaymentRequests(); }], ['rewards', () => syncRewards()],
    ['interest', () => onceDaily('interest', () => accrueInterest())],
    ['abandoned-signups', () => { const n = purgeAbandonedSignups(); if (n) log('info', 'removed abandoned sign-ups', { count: n }); }],
    ['reconcile', () => onceDaily('reconcile', () => { const r = reconcile('daily'); if (!r.balanced) log('error', 'reconciliation mismatch', { count: r.mismatches.length }); })]
  ];
  // Cleanup is a step like the others: a failure is logged, never thrown out of the timer (L40).
  steps.push(['cleanup', () => run('DELETE FROM otp_challenges WHERE expires_at < ?', Date.now() - 864e5)]);
  for (const [name, fn] of steps) {
    try { fn(); } catch (e) { log('error', `job ${name} failed`, { error: e.message }); }
  }
}

export function start() {
  const t = setInterval(tick, config.jobs.intervalMs);
  t.unref();
  return t;
}
