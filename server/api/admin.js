// Administrative API (back office). Separate admin identities and sessions, role-based access
// (viewer < maker < checker < superadmin), and maker-checker approval for sensitive actions.
// Admin actions never edit balances directly: money corrections are ledger reversals/refunds.
import { Router, rateLimit } from '../lib/http.js';
import { one, all, insert, update, run, json } from '../db/index.js';
import { AppError, bad, notFound, forbidden, now, id, token, sha256, verifySecret, str, amountFrom } from '../lib/util.js';
import * as Tx from '../engines/transactions.js';
import * as Kyc from '../engines/kyc.js';
import * as Acc from '../engines/accounts.js';
import * as TD from '../engines/deposits.js';
import * as Rep from '../engines/reports.js';
import { riskEvents, feeSchedule, limitsFor } from '../engines/risk.js';
import { config } from '../config.js';
import { audit } from '../engines/audit.js';
import { notify } from '../engines/notifications.js';
import { accrueInterest } from '../engines/savings.js';

export const admin = new Router();
const RANK = { viewer: 0, maker: 1, checker: 2, superadmin: 3 };

const authAdmin = min => ctx => {
  const t = (ctx.req.headers.authorization || '').replace(/^Bearer /, '');
  const s = t && one('SELECT * FROM admin_sessions WHERE token_hash = ?', sha256(t));
  if (!s || s.revoked_at || s.expires_at < now()) throw new AppError(401, 'unauthenticated', 'Admin sign-in required.');
  const a = one('SELECT * FROM admin_users WHERE id = ?', s.admin_id);
  if (RANK[a.role] < RANK[min]) throw forbidden(`Requires ${min} role.`);
  ctx.admin = a;
};

admin.post('/admin/api/login', rateLimit('admin-login', 5, 60e3), ctx => {
  const a = one('SELECT * FROM admin_users WHERE email = ?', String(ctx.body.email || '').toLowerCase());
  if (!a || !verifySecret(ctx.body.password, a.password_hash)) { audit('admin', a?.id || null, 'admin.login_failed', { ip: ctx.ip }); throw new AppError(401, 'invalid_credentials', 'Wrong email or password.'); }
  const t = token();
  insert('admin_sessions', { id: id('as_'), admin_id: a.id, token_hash: sha256(t), expires_at: now() + 8 * 3600e3, revoked_at: null, created_at: now() });
  audit('admin', a.id, 'admin.login', { ip: ctx.ip });
  return { token: t, admin: { id: a.id, email: a.email, role: a.role } };
});

admin.get('/admin/api/me', authAdmin('viewer'), ctx => ({ id: ctx.admin.id, email: ctx.admin.email, role: ctx.admin.role }));
admin.post('/admin/api/logout', authAdmin('viewer'), ctx => {
  const t = (ctx.req.headers.authorization || '').replace(/^Bearer /, '');
  run('UPDATE admin_sessions SET revoked_at = ? WHERE token_hash = ?', now(), sha256(t));
  audit('admin', ctx.admin.id, 'admin.logout');
  return { ok: true };
});
admin.get('/admin/api/admins', authAdmin('viewer'), () => all('SELECT id, email, role FROM admin_users ORDER BY email'));
admin.get('/admin/api/settings', authAdmin('viewer'), () => ({
  fees: feeSchedule().map(f => ({ ...f, defaultMinor: config.fees[f.channel], ...(one('SELECT updated_by, updated_at FROM fee_schedule WHERE channel = ?', f.channel) || {}) })),
  limitChannels: Object.entries(config.limits).map(([channel, l]) => ({ channel, perTxnMinor: l.perTxn, dailyMinor: l.daily }))
}));

admin.get('/admin/api/overview', authAdmin('viewer'), () => ({
  customers: one('SELECT COUNT(*) n FROM users').n,
  active: one("SELECT COUNT(*) n FROM users WHERE status = 'active'").n,
  pendingKyc: one("SELECT COUNT(*) n FROM kyc_verifications WHERE status = 'manual_review'").n,
  openReviews: one("SELECT COUNT(*) n FROM compliance_reviews WHERE status = 'open'").n,
  pendingApprovals: one("SELECT COUNT(*) n FROM admin_approvals WHERE status = 'pending'").n,
  openTickets: one("SELECT COUNT(*) n FROM support_tickets WHERE status IN ('open','in_progress')").n,
  txToday: one("SELECT COUNT(*) n, COALESCE(SUM(amount_minor),0) v FROM transactions WHERE direction = 'debit' AND created_at > ?", now() - 864e5),
  lastReconciliation: one('SELECT * FROM reconciliation_records ORDER BY run_at DESC LIMIT 1')
}));
admin.get('/admin/api/customers', authAdmin('viewer'), ctx => {
  const q = str(ctx.query.q, 80).trim();
  // Local mobile format (0917…) matches stored E.164 (+63917…).
  const mobile = q.replace(/[\s-]/g, '').replace(/^0(?=9\d)/, '+63');
  return all(`SELECT u.id, u.email, u.mobile, u.status, u.created_at, p.first_name, p.last_name, p.risk_rating FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id
  ${q ? "WHERE u.email LIKE ? OR p.last_name LIKE ? OR p.first_name LIKE ? OR (p.first_name || ' ' || p.last_name) LIKE ? OR u.mobile LIKE ?" : ''} ORDER BY u.created_at DESC LIMIT 100`, ...(q ? [...Array(4).fill('%' + q + '%'), '%' + mobile + '%'] : []));
});
admin.get('/admin/api/customers/:id', authAdmin('viewer'), ctx => {
  const u = one('SELECT id, email, mobile, status, created_at FROM users WHERE id = ?', ctx.params.id);
  if (!u) throw notFound('Customer');
  audit('admin', ctx.admin.id, 'admin.customer_viewed', { targetType: 'user', targetId: u.id });
  return { user: u, profile: one('SELECT * FROM customer_profiles WHERE user_id = ?', u.id), kyc: one('SELECT id, status, id_type, id_number_masked, liveness_score, sanctions_hit, reason FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', u.id), accounts: all('SELECT * FROM bank_accounts WHERE user_id = ? ORDER BY is_primary DESC, opened_at', u.id).map(Acc.staffView), limits: Object.keys(config.limits).map(c => limitsFor(u.id, c)), tickets: all('SELECT id, reference, category, subject, status, created_at FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', u.id), transactions: Tx.history(u.id, { limit: 30 }).items.map(t => ({ ...t, ...Tx.correctionOptions(t) })) };
});
admin.get('/admin/api/transactions', authAdmin('viewer'), ctx => all(`SELECT t.*, u.email FROM transactions t JOIN users u ON u.id = t.user_id ${ctx.query.status ? 'WHERE t.status = ?' : ''} ORDER BY t.created_at DESC LIMIT 200`, ...(ctx.query.status ? [ctx.query.status] : [])).map(t => ({ ...Tx.view(t), email: t.email, riskScore: t.risk_score, ...Tx.correctionOptions(t) })));
admin.get('/admin/api/risk-events', authAdmin('viewer'), () => riskEvents(200));
admin.get('/admin/api/reviews', authAdmin('viewer'), () => all("SELECT * FROM compliance_reviews ORDER BY status = 'open' DESC, created_at DESC LIMIT 200"));
admin.get('/admin/api/tickets', authAdmin('viewer'), () => all('SELECT t.*, u.email FROM support_tickets t JOIN users u ON u.id = t.user_id ORDER BY t.created_at DESC LIMIT 200'));
admin.get('/admin/api/audit', authAdmin('checker'), ctx => all(`SELECT * FROM audit_logs ${ctx.query.actor ? 'WHERE actor_id = ?' : ''} ORDER BY created_at DESC LIMIT 300`, ...(ctx.query.actor ? [ctx.query.actor] : [])));
admin.get('/admin/api/reconciliation', authAdmin('viewer'), () => all('SELECT * FROM reconciliation_records ORDER BY run_at DESC LIMIT 30').map(r => ({ ...r, mismatches: json(r.mismatches) })));
admin.post('/admin/api/reconciliation/run', authAdmin('maker'), ctx => { const r = Rep.reconcile('manual'); audit('admin', ctx.admin.id, 'admin.reconciliation_run'); return r; });
admin.get('/admin/api/approvals', authAdmin('viewer'), () => all('SELECT * FROM admin_approvals ORDER BY created_at DESC LIMIT 100').map(a => ({ ...a, payload: json(a.payload), result: json(a.result) })));

// Decisions on compliance reviews (KYC manual review, held transactions) need checker role.
admin.post('/admin/api/reviews/:id/decide', authAdmin('checker'), ctx => {
  const rv = one('SELECT * FROM compliance_reviews WHERE id = ?', ctx.params.id);
  if (!rv || rv.status !== 'open') throw bad('not_open', 'Review is not open.');
  const approve = ctx.body.decision === 'approve';
  const notes = str(ctx.body.notes, 300);
  if (!notes) throw bad('notes_required', 'Add a decision note for the audit trail.');
  let outcome = null;
  if (rv.subject_type === 'transaction') { if (approve) outcome = Tx.approveReview(rv.subject_id, ctx.admin.id); else Tx.rejectReview(rv.subject_id, ctx.admin.id); }
  if (rv.subject_type === 'kyc') Kyc.applyDecision(rv.user_id, approve ? 'approved' : 'rejected', approve ? null : (notes || 'Verification declined after review.'), ctx.admin.id);
  // An approved payment can still fail when it runs (recipient closed meanwhile, audit M25): the
  // review then says so instead of a plain "approved", and the reply tells the checker.
  const failed = approve && outcome?.status === 'failed';
  const recorded = failed ? `${notes} [Approved, but the payment failed when it ran: ${outcome.failureReason || 'unknown reason'} The held money was returned to the customer.]` : notes;
  update('compliance_reviews', rv.id, { status: approve ? 'approved' : 'rejected', decided_by: ctx.admin.id, notes: recorded, decided_at: now() });
  audit('admin', ctx.admin.id, 'admin.review_decided', { targetType: rv.subject_type, targetId: rv.subject_id, details: { approve, notes, ...(failed ? { paymentFailed: outcome.failureReason } : {}) } });
  return { ok: true, ...(outcome ? { transactionStatus: outcome.status, failureReason: outcome.failureReason || null } : {}) };
});
admin.post('/admin/api/tickets/:id', authAdmin('maker'), ctx => {
  const t = one('SELECT * FROM support_tickets WHERE id = ?', ctx.params.id);
  if (!t) throw notFound('Ticket');
  const status = ['open', 'in_progress', 'resolved', 'closed'].includes(ctx.body.status) ? ctx.body.status : t.status;
  update('support_tickets', t.id, { status, resolution: str(ctx.body.resolution, 500) || t.resolution, updated_at: now() });
  if (status === 'resolved') notify(t.user_id, 'system', 'Support request resolved', `Ref ${t.reference}: ${str(ctx.body.resolution, 200) || 'resolved'}`);
  audit('admin', ctx.admin.id, 'admin.ticket_updated', { targetType: 'ticket', targetId: t.id, details: { status } });
  return { ok: true };
});

// ----- maker-checker --------------------------------------------------------------------------
// A running time deposit is only locked by its account status, so staff may freeze it (or put the
// deposit lock back) but never make it active or close it; money placements and payouts of a deposit
// are never reversed or refunded. Checked when the request is made and again when it is approved.
const runningDeposit = accountId => one("SELECT id FROM time_deposits WHERE account_id = ? AND status = 'active'", accountId);
const noDepositUnlock = p => {
  if (runningDeposit(p.accountId) && !['frozen', 'restricted'].includes(p.status))
    throw bad('time_deposit_running', 'This account holds a running time deposit. It can be frozen or restricted, not made active or closed. The customer can close the deposit early, or it pays out at maturity.');
};
const noDepositMoney = p => {
  const t = one('SELECT type FROM transactions WHERE id = ?', p.transactionId);
  if (t && Tx.TIME_DEPOSIT_TYPES.includes(t.type)) throw bad('time_deposit_transaction', 'Time deposit placements and payouts cannot be reversed or refunded. The customer can close the deposit early instead.');
};
/** Reversal / refund requests are checked against the same rules the ledger engine applies
 *  (Tx.correctionOptions), at request time and again at approval (audit H15). */
const txFor = p => { const t = one('SELECT * FROM transactions WHERE id = ?', p.transactionId); if (!t) throw notFound('Transaction'); return t; };
const checkReversible = p => {
  noDepositMoney(p);
  const o = Tx.correctionOptions(txFor(p));
  if (!o.reversible) throw bad('not_reversible', o.refundedMinor ? 'Part of this payment was already refunded. Refund the rest instead of reversing it.' : 'Only completed outgoing payments (not time deposits) can be reversed.');
};
const checkRefundable = p => {
  noDepositMoney(p);
  if (!Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0) throw bad('amount', 'Invalid amount.');
  const o = Tx.correctionOptions(txFor(p));
  if (!o.refundable) throw bad('not_refundable', 'Only completed merchant, bill or card payments that are not fully refunded can be refunded.');
  if (p.amountMinor > o.refundableMinor) throw bad('refund_too_large', `The refund is more than what is left to refund (${peso(o.refundableMinor)}).`);
};
/** Customer limits: positive whole centavos, within the channel maximums, per transaction <= daily
 *  (audit H14). Checked at request time and again at approval. */
const checkLimit = p => {
  const d = config.limits[p.channel];
  if (!d) throw bad('channel', 'Unknown limit channel.');
  if (!one('SELECT id FROM users WHERE id = ?', p.userId)) throw notFound('Customer');
  if (!Number.isSafeInteger(p.dailyMinor) || p.dailyMinor <= 0) throw bad('limit', 'Enter a daily limit above ₱0.');
  if (p.dailyMinor > d.daily) throw bad('limit', `Above the maximum daily limit for this channel (${peso(d.daily)}).`);
  if (!Number.isSafeInteger(p.perTxnMinor) || p.perTxnMinor <= 0) throw bad('limit', 'Enter a per-transaction limit above ₱0.');
  if (p.perTxnMinor > d.perTxn) throw bad('limit', `Above the maximum per-transaction limit for this channel (${peso(d.perTxn)}).`);
  if (p.perTxnMinor > p.dailyMinor) throw bad('limit', 'The per-transaction limit cannot be above the daily limit.');
};
const peso = m => '₱' + (m / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ACTIONS = {
  // reason: internal, stays in the approval and the audit log. customerMessage (optional): the only
  // text about the change the customer sees; without it they get a fixed message per status (H17).
  restrict_account: { validate: p => { if (!['frozen', 'restricted', 'active', 'closed'].includes(p.status)) throw bad('status', 'Invalid status.'); if (!one('SELECT id FROM bank_accounts WHERE id = ?', p.accountId)) throw notFound('Account'); noDepositUnlock(p); p.customerMessage = str(p.customerMessage, 200).trim() || null; },
    run: p => { noDepositUnlock(p); if (runningDeposit(p.accountId) && p.status === 'restricted') p = { ...p, reason: TD.LOCK_REASON, customerMessage: TD.LOCK_REASON }; if (p.status === 'closed') { const a = Acc.view(one('SELECT * FROM bank_accounts WHERE id = ?', p.accountId)); if (a.currentMinor !== 0) throw bad('balance_not_zero', 'Account balance must be zero before closing; pay out via a transfer first.'); } Acc.setStatus(p.accountId, p.status, p.reason, p.customerMessage || null); const a = one('SELECT user_id, nickname FROM bank_accounts WHERE id = ?', p.accountId); notify(a.user_id, 'security', 'Account status changed', `${a.nickname} is now ${p.status}.${p.customerMessage && p.status !== 'active' ? ' ' + p.customerMessage : ''}`); return { ok: true }; } },
  reverse_transaction: { validate: checkReversible, run: p => { checkReversible(p); return Tx.reverseTransaction(p.transactionId, p.reason); } },
  refund_transaction: { validate: checkRefundable, run: p => { checkRefundable(p); return Tx.refundTransaction(p.transactionId, p.amountMinor, p.reason); } },
  set_fee: { validate: p => { if (!(p.channel in config.fees)) throw bad('channel', 'Unknown fee channel.'); if (!Number.isSafeInteger(p.feeMinor) || p.feeMinor < 0 || p.feeMinor > 100_000) throw bad('fee', 'Fee must be ₱0 to ₱1,000.'); },
    run: p => { run('INSERT INTO fee_schedule (channel, fee_minor, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(channel) DO UPDATE SET fee_minor = excluded.fee_minor, updated_by = excluded.updated_by, updated_at = excluded.updated_at', p.channel, p.feeMinor, p.makerId, now()); return { ok: true }; } },
  set_customer_limit: { validate: checkLimit,
    run: p => { checkLimit(p); run('INSERT INTO transaction_limits (user_id, channel, per_txn_minor, daily_minor) VALUES (?,?,?,?) ON CONFLICT(user_id, channel) DO UPDATE SET per_txn_minor = excluded.per_txn_minor, daily_minor = excluded.daily_minor', p.userId, p.channel, p.perTxnMinor, p.dailyMinor); notify(p.userId, 'system', 'Limit updated', `Your ${p.channel} daily limit was updated after review.`); return { ok: true }; } }
};
admin.post('/admin/api/approvals', authAdmin('maker'), ctx => {
  const a = ACTIONS[ctx.body.action];
  if (!a) throw bad('action', 'Unknown action.');
  const reason = str(ctx.body.reason, 300);
  if (reason.length < 5) throw bad('reason', 'Give a reason for the audit trail.');
  const payload = { ...(ctx.body.payload || {}), reason, makerId: ctx.admin.id };
  if (payload.amount !== undefined) payload.amountMinor = amountFrom({ amount: payload.amount });
  a.validate(payload);
  const row = { id: id('ap_'), action: ctx.body.action, payload: JSON.stringify(payload), reason, maker_id: ctx.admin.id, checker_id: null, status: 'pending', result: null, created_at: now(), decided_at: null };
  insert('admin_approvals', row);
  audit('admin', ctx.admin.id, 'admin.approval_requested', { targetType: 'approval', targetId: row.id, details: { action: row.action } });
  return { id: row.id, status: 'pending' };
});
admin.post('/admin/api/approvals/:id/decide', authAdmin('checker'), ctx => {
  const ap = one('SELECT * FROM admin_approvals WHERE id = ?', ctx.params.id);
  if (!ap || ap.status !== 'pending') throw bad('not_pending', 'Approval is not pending.');
  if (ap.maker_id === ctx.admin.id) throw forbidden('The maker of a request cannot approve it (four-eyes rule).');
  if (ctx.body.decision !== 'approve') {
    update('admin_approvals', ap.id, { status: 'rejected', checker_id: ctx.admin.id, decided_at: now() });
    audit('admin', ctx.admin.id, 'admin.approval_rejected', { targetType: 'approval', targetId: ap.id });
    return { status: 'rejected' };
  }
  try {
    const result = ACTIONS[ap.action].run(json(ap.payload));
    update('admin_approvals', ap.id, { status: 'approved', checker_id: ctx.admin.id, decided_at: now(), result: JSON.stringify(result || {}) });
    audit('admin', ctx.admin.id, 'admin.approval_executed', { targetType: 'approval', targetId: ap.id, details: { action: ap.action } });
    return { status: 'approved', result };
  } catch (e) {
    update('admin_approvals', ap.id, { status: 'failed', checker_id: ctx.admin.id, decided_at: now(), result: JSON.stringify({ error: e.message }) });
    throw e;
  }
});
admin.post('/admin/api/jobs/accrue-interest', authAdmin('superadmin'), ctx => { const n = accrueInterest(str(ctx.body.day, 10) || undefined); audit('admin', ctx.admin.id, 'admin.interest_accrual'); return { accounts: n }; });
