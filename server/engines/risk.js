// Fraud detection & risk engine. Configurable rules (config.risk) each contribute a score
// and a decision: approve | review (funds held, compliance review opened) | reject.
// Also hosts fee and transaction-limit policy, which the transaction engine consults.
import { one, all, insert } from '../db/index.js';
import { id, now, startOfDay, AppError } from '../lib/util.js';
import { config } from '../config.js';

const R = config.risk;

// ----- fees ----------------------------------------------------------------------------
export function feeFor(channel) {
  const row = one('SELECT fee_minor FROM fee_schedule WHERE channel = ?', channel);
  return row ? row.fee_minor : (config.fees[channel] ?? 0);
}
export const feeSchedule = () => Object.keys(config.fees).map(c => ({ channel: c, feeMinor: feeFor(c) }));

// ----- limits --------------------------------------------------------------------------
export function limitsFor(userId, channel) {
  const def = config.limits[channel];
  if (!def) return null;
  const row = one('SELECT * FROM transaction_limits WHERE user_id = ? AND channel = ?', userId, channel);
  return { channel, perTxnMinor: row?.per_txn_minor ?? def.perTxn, dailyMinor: row?.daily_minor ?? def.daily, maxPerTxnMinor: def.perTxn, maxDailyMinor: def.daily };
}
export const RAIL_CHANNEL = { lux: 'lux', own: null, instapay: 'instapay', pesonet: 'pesonet', biller: 'bills', qrph: 'qr', otc: 'cash_out', cash_out_bank: 'cash_out', card: 'card' };

export function usedToday(userId, channel) {
  // Cash in from a linked bank is money in (credit), so it is counted separately from payments.
  if (channel === 'cash_in') return one(`SELECT COALESCE(SUM(amount_minor),0) s FROM transactions WHERE user_id = ? AND type = 'cash_in' AND rail = 'instapay'
    AND status IN ('pending','authorized','processing','completed') AND created_at >= ?`, userId, startOfDay()).s;
  const rails = Object.entries(RAIL_CHANNEL).filter(([, c]) => c === channel).map(([r]) => r);
  if (!rails.length) return 0;
  // Bank cash-out settles over InstaPay (rail 'instapay') but is a Cash out: it counts against the
  // Cash out limit and not against InstaPay (see sendMoney limitRail).
  return one(`SELECT COALESCE(SUM(amount_minor),0) s FROM transactions WHERE user_id = ? AND direction = 'debit'
    AND (CASE WHEN type = 'cash_out' AND rail = 'instapay' THEN 'cash_out_bank' ELSE rail END) IN (${rails.map(() => '?').join(',')})
    AND status IN ('pending','authorized','processing','completed') AND created_at >= ?`,
    userId, ...rails, startOfDay()).s;
}

export function checkLimits(userId, rail, amountMinor) {
  const channel = RAIL_CHANNEL[rail];
  return channel ? checkChannel(userId, channel, amountMinor) : null;
}
export function checkChannel(userId, channel, amountMinor) {
  const l = limitsFor(userId, channel);
  if (amountMinor > l.perTxnMinor) throw new AppError(422, 'limit_per_txn', `This is above your per-transaction limit of ₱${(l.perTxnMinor / 100).toLocaleString('en-PH')}.`, { limit: l });
  const used = usedToday(userId, channel);
  if (used + amountMinor > l.dailyMinor) throw new AppError(422, 'limit_daily', `This would exceed your daily limit. You can still ${channel === 'cash_in' ? 'add' : 'send'} ₱${(Math.max(0, l.dailyMinor - used) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} today.`, { limit: l, usedMinor: used });
  return { ...l, usedMinor: used };
}

// ----- risk scoring --------------------------------------------------------------------
/**
 * ctx: { userId, sessionDeviceId, amountMinor, rail, counterpartyKey, counterpartyName, beneficiaryCreatedAt, typedRecipient, allowDuplicate }
 * Returns { score, decision, reasons: [{rule, score, decision, detail}] }
 */
// ----- sanctions / watchlist screening -------------------------------------------------------
// Screens the recipient's FULL name (never the masked display name such as "Juan D." — a masked
// name can't match a full-name entry). Matching ignores case, accents, punctuation and word order:
// an entry matches when every word of it appears in the name ("DELA CRUZ, Juan" = "juan dela cruz").
const words = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
export function screenName(name) {
  const have = new Set(words(name));
  if (!have.size) return null;
  return R.watchlist.find(entry => { const need = words(entry); return need.length && need.every(w => have.has(w)); }) || null;
}

export function assess(c) {
  const reasons = [];
  const add = (rule, score, decision, detail) => reasons.push({ rule, score, decision, detail });
  const t = now();

  // 1. sanctions / high-risk recipient watchlist (full legal name when the caller has it)
  const hit = screenName(c.screeningName || c.counterpartyName);
  if (hit) add('watchlist_recipient', 100, 'reject', 'Recipient matches a watchlist entry');

  // 2. velocity
  const recent = one(`SELECT COUNT(*) n FROM transactions WHERE user_id = ? AND direction = 'debit' AND created_at > ?`, c.userId, t - R.velocityWindowMs).n;
  if (recent >= R.velocityCount) add('velocity', 70, 'reject', `${recent} outgoing transactions in 10 minutes`);

  // 3. duplicate payment (same counterparty + amount within window)
  if (!c.allowDuplicate && c.counterpartyKey) {
    const dup = one(`SELECT reference FROM transactions WHERE user_id = ? AND direction = 'debit' AND counterparty_detail = ? AND amount_minor = ?
      AND status IN ('pending','processing','completed') AND created_at > ?`, c.userId, c.counterpartyKey, c.amountMinor, t - R.duplicateWindowMs);
    if (dup) throw new AppError(409, 'possible_duplicate', `You sent the same amount to this recipient a moment ago (ref ${dup.reference}). Send again anyway?`, { reference: dup.reference });
  }

  // 4. large amount to a new recipient: a beneficiary saved less than 24 h ago, or a recipient typed
  //    in that this customer has never paid (otherwise typing the number instead of saving it would
  //    skip this check, audit H8)
  if (c.amountMinor >= R.reviewAmount) {
    if (c.beneficiaryCreatedAt && t - c.beneficiaryCreatedAt < R.newBeneficiaryWindowMs)
      add('new_beneficiary_large_amount', 60, 'review', 'Large transfer to a beneficiary added less than 24 hours ago');
    else if (c.typedRecipient && c.counterpartyKey && !one(`SELECT id FROM transactions WHERE user_id = ? AND direction = 'debit' AND status = 'completed' AND counterparty_detail = ? LIMIT 1`, c.userId, c.counterpartyKey))
      add('new_beneficiary_large_amount', 60, 'review', 'Large transfer to a recipient never paid before');
  }

  // 5. abnormal amount vs 90-day average
  const avg = one(`SELECT AVG(amount_minor) a, COUNT(*) n FROM transactions WHERE user_id = ? AND direction = 'debit' AND status = 'completed' AND created_at > ?`, c.userId, t - 90 * 864e5);
  if (avg.n >= 3 && c.amountMinor > avg.a * R.abnormalMultiplier && c.amountMinor >= R.abnormalFloor)
    add('abnormal_amount', 40, 'review', `Amount is ${(c.amountMinor / avg.a).toFixed(1)}x the 90-day average`);

  // 6. recently trusted device + significant amount (account takeover indicator)
  const dev = c.sessionDeviceId && one('SELECT trusted_at FROM trusted_devices WHERE user_id = ? AND device_id = ?', c.userId, c.sessionDeviceId);
  if (dev && t - dev.trusted_at < R.newDeviceWindowMs && c.amountMinor >= R.newDeviceAmount)
    add('new_device_amount', 50, 'review', 'Significant amount from a device trusted less than an hour ago');

  // 7. recent failed PIN / login attempts
  const u = one('SELECT failed_pins, failed_logins FROM users WHERE id = ?', c.userId);
  if (u && (u.failed_pins >= 3 || u.failed_logins >= 3)) add('recent_auth_failures', 30, 'review', 'Several recent failed authentication attempts');

  const score = Math.min(100, reasons.reduce((s, r) => s + r.score, 0));
  const decision = reasons.some(r => r.decision === 'reject') ? 'reject' : reasons.some(r => r.decision === 'review') ? 'review' : 'approve';
  return { score, decision, reasons };
}

export function recordRisk(userId, transactionId, result) {
  for (const r of result.reasons) insert('risk_events', { id: id('re_'), user_id: userId, transaction_id: transactionId, rule: r.rule, score: r.score, decision: r.decision, details: r.detail, created_at: now() });
}
export const riskEvents = (limit = 100) => all('SELECT * FROM risk_events ORDER BY created_at DESC LIMIT ?', limit);
