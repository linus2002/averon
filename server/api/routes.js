// Customer API. Every money-moving or sensitive call is validated and authorized here on the
// server (ownership, status, limits, PIN/biometric step-up, idempotency). See docs/API.md.
import { randomBytes } from 'node:crypto';
import { Router, rateLimit } from '../lib/http.js';
import { one, all, update, insert, run, json } from '../db/index.js';
import { config } from '../config.js';
import { AppError, bad, forbidden, notFound, now, id, str, amountFrom, normEmail, normMobile, checkPassword, checkPin, hashSecret, verifySecret, hashPin, verifyPin, maskAcct, reference, fmt, decrypt, manilaDay, MANILA_MS } from '../lib/util.js';
import * as Auth from '../engines/auth.js';
import * as Kyc from '../engines/kyc.js';
import * as Acc from '../engines/accounts.js';
import * as Tx from '../engines/transactions.js';
import * as Risk from '../engines/risk.js';
import * as Pay from '../engines/payments.js';
import * as Cards from '../engines/cards.js';
import * as Sav from '../engines/savings.js';
import * as TD from '../engines/deposits.js';
import * as Load from '../engines/load.js';
import * as Req from '../engines/requests.js';
import * as Rw from '../engines/rewards.js';
import * as Rep from '../engines/reports.js';
import * as Notif from '../engines/notifications.js';
import { audit } from '../engines/audit.js';
import { nameInquiry, BANKS } from '../adapters/sandbox.js';

export const r = new Router();

// ----- guards ---------------------------------------------------------------------------
const authed = ctx => {
  const { session, user } = Auth.authenticate((ctx.req.headers.authorization || '').replace(/^Bearer /, ''));
  ctx.session = session; ctx.user = user;
};
const active = ctx => {
  authed(ctx);
  if (ctx.user.status !== 'active') throw new AppError(403, 'not_active', 'Finish setting up your account first.', { status: ctx.user.status });
};
const onboarding = ctx => {
  authed(ctx);
  if (!['onboarding', 'rejected', 'pending_review'].includes(ctx.user.status)) throw new AppError(409, 'already_active', 'Your account is already set up.');
};
// Changing onboarding data or submitting is only allowed while the customer is actually filling it
// in. Once submitted (pending_review, including manual / sanctions review) the data is frozen until a
// decision; a rejected customer must call /retry first. Read-only routes keep using `onboarding`.
const onboardingEdit = ctx => {
  onboarding(ctx);
  if (ctx.user.status === 'pending_review') throw new AppError(409, 'under_review', 'Your details are being verified. You can make changes if we ask you to try again.');
  if (ctx.user.status === 'rejected') throw new AppError(409, 'retry_required', 'Tap "Try again" to update your details.');
};
const idem = ctx => {
  const k = ctx.req.headers['idempotency-key'];
  if (!k || !/^[\w:-]{8,80}$/.test(k)) throw bad('idempotency_key_required', 'Missing Idempotency-Key header.');
  return k;
};
/** Replay of an already-used Idempotency-Key: returns the original payment only when the retry is
 *  for the same payment (amount, and target where given); otherwise 409, never the old payment. */
const replayOf = (ctx, key, amountMinor, sameTarget = () => true) => {
  const t = one('SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', ctx.user.id, key);
  if (!t) return null;
  if ((amountMinor != null && t.amount_minor !== amountMinor) || !sameTarget(t))
    throw new AppError(409, 'idempotency_conflict', 'This request key was already used for a different payment.');
  return { ...Tx.view(t), replayed: true };
};
const meta = t => json(t.metadata) || {};
// The device id is required and validated (never a trusted empty string; audit H7).
const device = ctx => ({ deviceId: Auth.assertDeviceId(ctx.body.deviceId), deviceName: str(ctx.body.deviceName, 60), ip: ctx.ip });
const limiter = {
  auth: rateLimit('auth', 10, 60e3), otp: rateLimit('otp', 6, 60e3), money: rateLimit('money', 20, 60e3), reveal: rateLimit('reveal', 5, 60e3),
  lookup: rateLimit('lookup', 10, 60e3)   // finding a customer's name by mobile / account number (audit M30)
};

// ----- public ---------------------------------------------------------------------------
r.get('/api/config', () => ({ brandName: config.brandName, sandbox: config.sandbox, currency: 'PHP', idleTimeoutMs: config.session.idleTimeoutMs, version: config.version, demoStaffPassword: config.sandbox && !config.staffPassword }));

// ----- auth -------------------------------------------------------------------------------
r.post('/api/auth/register', limiter.auth, ctx => {
  const b = ctx.body;
  const mobile = normMobile(b.mobile), email = normEmail(b.email);
  checkPassword(b.password);
  if (b.acceptTerms !== true) throw bad('terms_required', 'Please accept the terms and privacy policy to continue.');
  Auth.assertDeviceId(b.deviceId);
  // A sign-up that never verified anything and was left for config.onboarding.takeoverAfterMs does
  // not keep the mobile / email reserved: it is removed and this registration proceeds (audit P6).
  for (const u of all('SELECT id FROM users WHERE mobile = ? OR email = ?', mobile, email))
    if (!Auth.removeIfAbandoned(u.id, config.onboarding.takeoverAfterMs)) throw new AppError(409, 'already_registered', 'This mobile number or email is already registered. Sign in instead.');
  const u = { id: id('us_'), email, mobile, password_hash: hashSecret(b.password), pin_hash: null, status: 'onboarding', mobile_verified: 0, email_verified: 0, failed_logins: 0, locked_until: null, failed_pins: 0, pin_locked_until: null, onboarding_step: 'contact', created_at: now() };
  insert('users', u);
  insert('customer_profiles', { user_id: u.id, marketing_consent: b.marketing ? 1 : 0, updated_at: now() });
  Auth.trustDevice(u.id, b.deviceId, b.deviceName);
  audit('user', u.id, 'auth.registered', { ip: ctx.ip });
  const tokens = Auth.createSession(u, device(ctx));
  const otp = Auth.issueOtp({ userId: u.id, channel: 'sms', destination: mobile, purpose: 'verify_mobile' });
  return { ...tokens, user: Auth.publicUser(u), otp };
});
r.post('/api/auth/login', limiter.auth, ctx => Auth.login({ identifier: ctx.body.identifier, password: ctx.body.password, ...device(ctx) }));
r.post('/api/auth/login/verify-device', limiter.otp, ctx => Auth.verifyNewDevice({ challengeId: ctx.body.challengeId, code: ctx.body.code, ...device(ctx) }));
r.post('/api/auth/unlock', limiter.auth, ctx => Auth.pinUnlock({ userId: str(ctx.body.userId, 40), pin: ctx.body.pin, ...device(ctx) }));
r.post('/api/auth/biometric/challenge', limiter.auth, ctx => Auth.biometricChallenge(str(ctx.body.userId, 40), device(ctx).deviceId));
r.post('/api/auth/biometric/unlock', limiter.auth, ctx => Auth.biometricUnlock({ userId: str(ctx.body.userId, 40), challenge: ctx.body.challenge, signature: ctx.body.signature, ...device(ctx) }));
r.post('/api/auth/refresh', limiter.auth, ctx => Auth.refreshSession(ctx.body.refreshToken));
r.post('/api/auth/logout', authed, ctx => { Auth.revokeSession(ctx.session.id); audit('user', ctx.user.id, 'auth.logout'); return { ok: true }; });
r.post('/api/auth/forgot', limiter.otp, ctx => Auth.forgotStart(ctx.body.identifier));
r.post('/api/auth/forgot/verify', limiter.otp, ctx => Auth.forgotVerify(ctx.body.challengeId, ctx.body.code, str(ctx.body.birthDate, 10)));
r.post('/api/auth/reset', limiter.auth, ctx => { checkPassword(ctx.body.password); Auth.resetPassword(ctx.body.resetToken, ctx.body.password); return { ok: true }; });
r.post('/api/auth/recover', limiter.otp, ctx => Auth.recoveryStart({ identifier: ctx.body.identifier, birthDate: str(ctx.body.birthDate, 10), idLast4: str(ctx.body.idLast4, 8) }));
r.post('/api/auth/recover/verify', limiter.otp, ctx => Auth.recoveryVerify(ctx.body.challengeId, ctx.body.code));

// ----- onboarding -------------------------------------------------------------------------
r.get('/api/onboarding/options', () => ({ idTypes: Kyc.ID_TYPES.map(({ code, name, hint }) => ({ code, name, hint })), incomeBands: Kyc.INCOME_BANDS, steps: Kyc.STEPS }));
r.get('/api/onboarding/status', authed, ctx => ({ ...Kyc.status(ctx.user.id), user: Auth.publicUser(ctx.user) }));
r.post('/api/onboarding/otp/send', onboardingEdit, limiter.otp, ctx => {
  const ch = ctx.body.channel === 'email' ? 'email' : 'sms';
  return Auth.issueOtp({ userId: ctx.user.id, channel: ch, destination: ch === 'sms' ? ctx.user.mobile : ctx.user.email, purpose: ch === 'sms' ? 'verify_mobile' : 'verify_email' });
});
r.post('/api/onboarding/otp/verify', onboardingEdit, limiter.otp, ctx => {
  // Without a challenge id (the app was refreshed during the resend cooldown and lost it), the code
  // is checked against the latest unexpired code sent to this customer on that channel (audit M5).
  let challengeId = ctx.body.challengeId;
  if (!challengeId && ['sms', 'email'].includes(ctx.body.channel)) {
    challengeId = one('SELECT id FROM otp_challenges WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
      ctx.user.id, ctx.body.channel === 'sms' ? 'verify_mobile' : 'verify_email', now())?.id;
  }
  const ch = Auth.verifyOtp(challengeId, ctx.body.code, 'verify_');
  if (ch.user_id !== ctx.user.id) throw forbidden();
  update('users', ctx.user.id, ch.purpose === 'verify_mobile' ? { mobile_verified: 1 } : { email_verified: 1 });
  const u = one('SELECT * FROM users WHERE id = ?', ctx.user.id);
  if (u.mobile_verified && u.email_verified && u.onboarding_step === 'contact') update('users', u.id, { onboarding_step: 'personal' });
  if (ch.purpose === 'verify_mobile' && !u.email_verified) {
    // The mobile is verified at this point; a resend cooldown on the follow-up email code must not
    // turn that success into an error (the email code sent moments ago is still valid).
    let next = null;
    try { next = Auth.issueOtp({ userId: u.id, channel: 'email', destination: u.email, purpose: 'verify_email' }); }
    catch (e) { if (e.code !== 'otp_cooldown') throw e; }
    return { verified: 'mobile', next };
  }
  return { verified: ch.purpose === 'verify_mobile' ? 'mobile' : 'email' };
});
r.put('/api/onboarding/personal', onboardingEdit, ctx => { Kyc.savePersonal(ctx.user, ctx.body); return { ok: true }; });
r.put('/api/onboarding/address', onboardingEdit, ctx => { Kyc.saveAddress(ctx.user, ctx.body); return { ok: true }; });
r.put('/api/onboarding/employment', onboardingEdit, ctx => { Kyc.saveEmployment(ctx.user, ctx.body); return { ok: true }; });
r.put('/api/onboarding/identity', onboardingEdit, ctx => { Kyc.saveIdentity(ctx.user, ctx.body); return { ok: true }; });
r.put('/api/onboarding/selfie', onboardingEdit, ctx => { Kyc.saveSelfie(ctx.user, ctx.body); return { ok: true }; });
r.put('/api/onboarding/pin', onboardingEdit, ctx => {
  checkPin(ctx.body.pin);
  if (ctx.body.pin !== ctx.body.confirm) throw bad('pin_mismatch', 'The PINs do not match.');
  Kyc.savePin(ctx.user, ctx.body.pin); return { ok: true };
});
r.post('/api/onboarding/biometric', onboardingEdit, ctx => {
  const out = ctx.body.enabled ? Auth.biometricEnable(ctx.user, ctx.session.device_id) : {};
  update('users', ctx.user.id, { onboarding_step: 'review' });
  return out;
});
r.get('/api/onboarding/review', onboarding, ctx => {
  const p = one('SELECT * FROM customer_profiles WHERE user_id = ?', ctx.user.id);
  const k = one('SELECT id_type, id_number_masked, document_status, selfie_status FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', ctx.user.id);
  return { profile: p, kyc: k, user: Auth.publicUser(ctx.user) };
});
r.post('/api/onboarding/submit', onboardingEdit, ctx => Kyc.submit(ctx.user));
r.post('/api/onboarding/retry', onboarding, ctx => { Kyc.retry(ctx.user); return { ok: true }; });

// ----- me / dashboard ---------------------------------------------------------------------
r.get('/api/me', authed, ctx => {
  const p = one('SELECT * FROM customer_profiles WHERE user_id = ?', ctx.user.id) || {};
  return { user: Auth.publicUser(ctx.user), profile: {
    firstName: p.first_name, middleName: p.middle_name, lastName: p.last_name, birthDate: p.birth_date, nationality: p.nationality, gender: p.gender,
    addressLine: p.address_line, barangay: p.barangay, city: p.city, province: p.province, postalCode: p.postal_code,
    employmentStatus: p.employment_status, employer: p.employer, occupation: p.occupation, incomeBand: p.income_band, sourceOfFunds: p.source_of_funds,
    marketingConsent: !!p.marketing_consent }, unread: Notif.unreadCount(ctx.user.id) };
});
r.get('/api/dashboard', active, ctx => {
  const accounts = Acc.listAccounts(ctx.user.id);
  const sp = Rep.spending(ctx.user.id);
  const m = new Date(now() + MANILA_MS), monthStart = Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1) - MANILA_MS;
  return {
    accounts, unread: Notif.unreadCount(ctx.user.id),
    // Total balance = current balance of every open account (main, savings, goals, time deposits),
    // the same figure and label as the Accounts screen (audit L12).
    totalMinor: accounts.reduce((s, a) => s + a.currentMinor, 0),
    availableMinor: accounts.reduce((s, a) => s + a.availableMinor, 0),
    // Daily interest is summed into one line instead of filling Recent activity (audit M13).
    interestMonthMinor: one("SELECT COALESCE(SUM(amount_minor - fee_minor), 0) s FROM transactions WHERE user_id = ? AND type = 'interest' AND status = 'completed' AND created_at >= ?", ctx.user.id, monthStart).s,
    spentMonthMinor: sp.totalMinor, incomeMonthMinor: sp.incomeMinor, changePct: sp.changePct,
    savingsMinor: accounts.filter(a => a.type !== 'checking').reduce((s, a) => s + a.currentMinor, 0),
    monthly: Rep.monthly(ctx.user.id, 6), recent: Tx.history(ctx.user.id, { limit: 5, exclude: 'interest' }).items,
    topCategory: sp.categories[0] || null
  };
});

// ----- accounts ----------------------------------------------------------------------------
r.get('/api/accounts', active, ctx => Acc.listAccounts(ctx.user.id));
r.get('/api/accounts/:id', active, ctx => {
  const a = Acc.owned(ctx.user.id, ctx.params.id);
  const v = Acc.view(a);
  // Goal and time-deposit accounts are closed from their own screens (audit M11).
  if (a.type === 'goal') { v.goalId = one('SELECT id FROM savings_goals WHERE account_id = ?', a.id)?.id || null; v.timeDepositId = one('SELECT id FROM time_deposits WHERE account_id = ?', a.id)?.id || null; }
  v.limits = Object.keys(config.limits).map(c => ({ ...Risk.limitsFor(ctx.user.id, c), usedMinor: Risk.usedToday(ctx.user.id, c) }));
  v.closureRequested = !!one("SELECT id FROM support_tickets WHERE user_id = ? AND category = 'account_closure' AND status IN ('open','in_progress') AND message LIKE ?", ctx.user.id, '%' + a.account_number + '%');
  return v;
});
r.patch('/api/accounts/:id', active, ctx => {
  const a = Acc.owned(ctx.user.id, ctx.params.id);
  const n = str(ctx.body.nickname, 30);
  if (!n) throw bad('nickname', 'Enter a nickname.');
  update('bank_accounts', a.id, { nickname: n }); return Acc.view(one('SELECT * FROM bank_accounts WHERE id = ?', a.id));
});
r.post('/api/accounts/:id/close-request', active, ctx => {
  const a = Acc.owned(ctx.user.id, ctx.params.id);
  if (a.type === 'goal') throw bad('use_goal_close', 'Close this goal from Savings. Its balance goes back to your main account.');
  Auth.authorize(ctx, ctx.body);
  if (a.is_primary && Acc.listAccounts(ctx.user.id).some(x => x.id !== a.id && x.currentMinor > 0)) throw bad('other_balances', 'Move or close your other accounts before closing your main account.');
  const v = Acc.view(a);
  if (v.heldMinor > 0) throw bad('pending_items', 'Wait for pending transactions to finish first.');
  const t = { id: id('tk_'), reference: reference('TK'), user_id: ctx.user.id, transaction_id: null, category: 'account_closure', subject: `Close ${a.nickname}`,
    message: `Customer requested closure of account ${a.account_number}. Balance ${v.currentMinor}. Reason: ${str(ctx.body.reason, 300) || 'not given'}`, status: 'open', resolution: null, created_at: now(), updated_at: now() };
  insert('support_tickets', t);
  Acc.setStatus(a.id, 'closing', 'Closure requested by customer');
  audit('user', ctx.user.id, 'account.closure_requested', { targetType: 'account', targetId: a.id });
  Notif.notify(ctx.user.id, 'system', 'Closure request received', `We are closing ${a.nickname}. Any remaining balance will be sent to the account you choose with our team. Ref ${t.reference}.`);
  return { reference: t.reference };
});
r.get('/api/accounts/:id/statements', active, ctx => {
  const a = Acc.owned(ctx.user.id, ctx.params.id);
  const out = []; const d = new Date(); const opened = new Date(a.opened_at);
  for (let i = 0; i < 12; i++) { const dt = new Date(d.getFullYear(), d.getMonth() - i, 1); if (dt < new Date(opened.getFullYear(), opened.getMonth(), 1)) break; out.push({ year: dt.getFullYear(), month: dt.getMonth(), label: dt.toLocaleString('en-PH', { month: 'long', year: 'numeric' }), current: i === 0 }); }
  return out;
});
r.get('/api/accounts/:id/statements/:y/:m', active, ctx => Rep.statement(ctx.user.id, ctx.params.id, +ctx.params.y, +ctx.params.m));
r.get('/api/accounts/:id/interest', active, ctx => Sav.interestRecords(ctx.user.id, ctx.params.id));
// file downloads use a one-time token so the bearer token never appears in a URL
const downloads = new Map();
// One-time values expire on their own; drop them so the maps cannot grow forever (audit L40).
setInterval(() => { Auth.purgeExpired(downloads); Auth.purgeExpired(contactChanges); }, 60e3).unref();
r.post('/api/accounts/:id/statements/:y/:m/download', active, ctx => {
  Acc.owned(ctx.user.id, ctx.params.id);
  const t = id('dl_'); downloads.set(t, { userId: ctx.user.id, ...ctx.params, format: ctx.body.format === 'csv' ? 'csv' : 'html', exp: now() + 60e3 });
  return { url: `/api/download/${t}` };
});
r.get('/api/download/:token', ctx => {
  const d = downloads.get(ctx.params.token); downloads.delete(ctx.params.token);
  if (!d || d.exp < now()) throw notFound('Download');
  const st = Rep.statement(d.userId, d.id, +d.y, +d.m);
  const name = `statement-${st.account.number.slice(-4)}-${d.y}-${String(+d.m + 1).padStart(2, '0')}`;
  return d.format === 'csv'
    ? { __raw: Rep.statementCsv(st), type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${name}.csv"` }
    : (n => ({ __raw: Rep.statementHtml(st, { nonce: n }), type: 'text/html; charset=utf-8', nonce: n }))(randomBytes(16).toString('base64'));
});

// ----- transactions ---------------------------------------------------------------------------
r.get('/api/transactions', active, ctx => Tx.history(ctx.user.id, ctx.query));
r.get('/api/transactions/:id', active, ctx => Tx.detail(ctx.user.id, ctx.params.id));
r.post('/api/transactions/:id/cancel', active, ctx => { Tx.cancel(ctx.user.id, ctx.params.id); return Tx.detail(ctx.user.id, ctx.params.id); });

// ----- transfers -------------------------------------------------------------------------------
r.get('/api/transfers/options', active, ctx => ({
  banks: BANKS, fees: Risk.feeSchedule(),
  rails: [
    { code: 'own', name: 'Between my accounts', eta: 'Instant', feeMinor: 0 },
    { code: 'lux', name: `To a ${config.brandName} user`, eta: 'Instant', feeMinor: Risk.feeFor('lux') },
    { code: 'instapay', name: 'Other bank or e-wallet · InstaPay', eta: 'Real time, up to ₱50,000', feeMinor: Risk.feeFor('instapay') },
    { code: 'pesonet', name: 'Other bank · PESONet', eta: 'Same banking day if before cut-off', feeMinor: Risk.feeFor('pesonet') }
  ],
  purposes: ['Family support', 'Payment for goods', 'Payment for services', 'Rent', 'Loan payment', 'Savings', 'Gift', 'Other']
}));
r.get('/api/beneficiaries', active, ctx => all('SELECT * FROM beneficiaries WHERE user_id = ? AND removed_at IS NULL ORDER BY created_at DESC', ctx.user.id)
  .map(b => ({ id: b.id, rail: b.rail, name: b.name, nickname: b.nickname, bankCode: b.bank_code, bankName: b.bank_name, accountMasked: maskAcct(b.account_number), verified: !!b.verified, createdAt: b.created_at })));

function resolveRecipient(userId, { rail, bankCode, accountNumber, mobile }) {
  if (rail === 'lux') {
    let acc;
    if (mobile) { const u = one("SELECT id FROM users WHERE mobile = ? AND status = 'active'", normMobile(mobile)); acc = u && Acc.primaryAccount(u.id); }
    else { const n = String(accountNumber || '').replace(/\D/g, ''); if (!Acc.validAccountNumber(n)) throw bad('invalid_account', 'Check the account number. It has 13 digits.'); acc = Acc.byNumber(n); }
    if (!acc || acc.status === 'closed') throw bad('recipient_not_found', `We couldn't find a ${config.brandName} account with these details.`);
    if (acc.user_id === userId) throw bad('own_account', 'Use "Between my accounts" to move money to yourself.');
    if (acc.type !== 'checking') throw bad('recipient_not_found', 'Send to the recipient’s main account.');
    const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', acc.user_id);
    return { rail, name: `${p.first_name} ${p.last_name}`, maskedName: `${p.first_name} ${p.last_name[0]}.`, accountNumber: acc.account_number, accountMasked: maskAcct(acc.account_number), acc, bankName: config.brandName };
  }
  if (rail === 'instapay' || rail === 'pesonet') {
    const n = String(accountNumber || '').replace(/\D/g, '');
    const q = nameInquiry(bankCode, n);
    if (!q.ok) throw bad('recipient_not_found', q.error);
    return { rail, name: q.fullName, maskedName: q.maskedName, accountNumber: n, accountMasked: maskAcct(n), bankCode, bankName: BANKS.find(b => b.code === bankCode).name };
  }
  throw bad('rail', 'Choose a transfer type.');
}
r.post('/api/transfers/verify-recipient', active, limiter.money, ctx => {
  const x = resolveRecipient(ctx.user.id, ctx.body);
  return { name: x.maskedName, bankName: x.bankName, accountMasked: x.accountMasked };
});
r.post('/api/beneficiaries', active, ctx => {
  const x = resolveRecipient(ctx.user.id, ctx.body);
  const ex = one("SELECT id FROM beneficiaries WHERE user_id = ? AND rail = ? AND account_number = ? AND COALESCE(bank_code,'') = ? AND removed_at IS NULL", ctx.user.id, x.rail, x.accountNumber, x.bankCode || '');
  if (ex) throw new AppError(409, 'beneficiary_exists', 'This recipient is already saved.');
  // A saved recipient is a standing payment target: PIN / biometrics, like linking a bank (audit M29).
  Auth.authorize(ctx, ctx.body);
  const b = { id: id('bn_'), user_id: ctx.user.id, rail: x.rail, name: x.maskedName, nickname: str(ctx.body.nickname, 30) || null, bank_code: x.bankCode || null, bank_name: x.bankName, account_number: x.accountNumber, verified: 1, created_at: now(), removed_at: null };
  insert('beneficiaries', b);
  audit('user', ctx.user.id, 'beneficiary.added', { targetType: 'beneficiary', targetId: b.id });
  Notif.notify(ctx.user.id, 'security', 'Recipient added', `${b.nickname || b.name} (${b.bank_name}) was added to your saved recipients.`);
  return { id: b.id };
});
r.del('/api/beneficiaries/:id', active, ctx => { run('UPDATE beneficiaries SET removed_at = ? WHERE id = ? AND user_id = ?', now(), ctx.params.id, ctx.user.id); return { ok: true }; });

r.post('/api/transfers/quote', active, limiter.money, ctx => {
  const b = ctx.body;
  const amountMinor = amountFrom(b);
  const source = Acc.owned(ctx.user.id, b.sourceAccountId);
  Acc.assertCanDebit(source);
  let recipient, rail = b.rail, beneficiary = null;
  if (b.beneficiaryId) {
    beneficiary = one('SELECT * FROM beneficiaries WHERE id = ? AND user_id = ? AND removed_at IS NULL', b.beneficiaryId, ctx.user.id);
    if (!beneficiary) throw notFound('Recipient');
    rail = beneficiary.rail;
    recipient = resolveRecipient(ctx.user.id, { rail, bankCode: beneficiary.bank_code, accountNumber: beneficiary.account_number });
  } else if (rail === 'own') {
    const dest = Acc.owned(ctx.user.id, b.destAccountId);
    if (dest.id === source.id) throw bad('same_account', 'Choose a different account.');
    Acc.assertCanCredit(dest);
    recipient = { rail, name: dest.nickname, maskedName: dest.nickname, accountNumber: dest.account_number, accountMasked: maskAcct(dest.account_number), acc: dest, bankName: config.brandName };
  } else recipient = resolveRecipient(ctx.user.id, b);
  const feeMinor = rail === 'own' ? 0 : Risk.feeFor(rail);
  // A quote for a future (scheduled) transfer checks only the per-transfer limit now. Balance,
  // daily limits and fraud rules are checked on each send date, when they actually apply.
  const forSchedule = b.forSchedule === true;
  let limit;
  if (forSchedule) {
    const ch = Risk.RAIL_CHANNEL[rail];
    limit = ch ? Risk.limitsFor(ctx.user.id, ch) : null;
    if (limit && amountMinor > limit.perTxnMinor) throw new AppError(422, 'limit_per_txn', `This is above your per-transaction limit of ₱${(limit.perTxnMinor / 100).toLocaleString('en-PH')}.`, { limit });
  } else limit = Risk.checkLimits(ctx.user.id, rail, amountMinor);
  const avail = Acc.view(source).availableMinor;
  if (!forSchedule && avail < amountMinor + feeMinor) throw new AppError(422, 'insufficient_funds', 'Not enough available balance for this amount and fee.', { availableMinor: avail });
  const payload = { rail, sourceAccountId: source.id, amountMinor, feeMinor, forSchedule, recipient: { name: recipient.name, maskedName: recipient.maskedName, accountNumber: recipient.accountNumber, bankCode: recipient.bankCode || null, bankName: recipient.bankName, destAccountId: recipient.acc?.id || null }, beneficiaryId: beneficiary?.id || null, beneficiaryCreatedAt: beneficiary?.created_at || null,
    // Typed (not saved) recipient: the fraud rules treat one this customer never paid like a
    // beneficiary added just now, so typing the number cannot skip the large-amount review (H8).
    typedRecipient: !beneficiary && rail !== 'own' };
  const q = { id: id('qt_'), user_id: ctx.user.id, payload: JSON.stringify(payload), expires_at: now() + 5 * 60e3, used_at: null, created_at: now() };
  insert('transfer_quotes', q);
  return {
    quoteId: q.id, expiresAt: q.expires_at, rail, amountMinor, feeMinor, totalMinor: amountMinor + feeMinor, availableAfterMinor: avail - amountMinor - feeMinor,
    recipient: { name: recipient.maskedName, bankName: recipient.bankName, accountMasked: recipient.accountMasked },
    source: { nickname: source.nickname, accountMasked: maskAcct(source.account_number) }, limit,
    eta: rail === 'pesonet' ? 'Same banking day if before cut-off' : 'Instant'
  };
});

r.post('/api/transfers', active, limiter.money, ctx => {
  const key = idem(ctx);
  const q = one('SELECT * FROM transfer_quotes WHERE id = ? AND user_id = ?', ctx.body.quoteId, ctx.user.id);
  const qp = q && JSON.parse(q.payload);
  // A retry must carry the same reviewed quote (same amount and recipient) as the original.
  const replay = replayOf(ctx, key, qp ? qp.amountMinor : -1, t => !!qp && t.counterparty_detail === qp.recipient.accountNumber);
  if (replay) return replay;
  if (!q) throw notFound('Quote');
  if (q.used_at) throw new AppError(409, 'quote_used', 'This transfer was already submitted.');
  if (now() > q.expires_at) throw new AppError(410, 'quote_expired', 'This review expired. Please check the details again.');
  const p = JSON.parse(q.payload);
  if (p.forSchedule) throw bad('quote_for_schedule', 'This review was prepared for a scheduled transfer. Check the details again to send now.');
  Auth.authorize(ctx, ctx.body);
  const source = Acc.owned(ctx.user.id, p.sourceAccountId);
  run('UPDATE transfer_quotes SET used_at = ? WHERE id = ?', now(), q.id);
  const dest = p.recipient.destAccountId ? one('SELECT * FROM bank_accounts WHERE id = ?', p.recipient.destAccountId) : null;
  try {
    return Tx.sendMoney({
      user: ctx.user, session: ctx.session, source, dest, external: ['instapay', 'pesonet'].includes(p.rail) ? p.rail : null,
      type: p.rail === 'own' ? 'transfer_own' : p.rail === 'lux' ? 'transfer_p2p' : 'transfer_' + p.rail, rail: p.rail,
      category: p.rail === 'own' ? 'savings' : 'transfer', amountMinor: p.amountMinor, feeMinor: p.feeMinor,
      counterpartyName: p.rail === 'own' ? p.recipient.name : p.recipient.maskedName, screeningName: p.recipient.name, counterpartyKey: p.recipient.accountNumber,
      purpose: str(ctx.body.purpose, 40) || null, note: str(ctx.body.note, 80) || null, idempotencyKey: key,
      beneficiaryCreatedAt: p.beneficiaryCreatedAt, typedRecipient: !!p.typedRecipient, allowDuplicate: ctx.body.allowDuplicate === true,
      skipRisk: p.rail === 'own', skipLimits: p.rail === 'own', metadata: { bankCode: p.recipient.bankCode, bankName: p.recipient.bankName }
    });
  } catch (e) {
    run('UPDATE transfer_quotes SET used_at = NULL WHERE id = ?', q.id); // allow a corrected retry (e.g. duplicate confirmation)
    throw e;
  }
});

// Scheduled and repeating transfers: saves a reviewed quote as a schedule. The background job
// (Pay.runSchedules) sends each occurrence; pause / resume / cancel use /api/schedules/:id/:action.
r.post('/api/transfers/schedule', active, limiter.money, ctx => {
  const b = ctx.body;
  const q = one('SELECT * FROM transfer_quotes WHERE id = ? AND user_id = ?', b.quoteId, ctx.user.id);
  if (!q) throw notFound('Quote');
  if (q.used_at) throw new AppError(409, 'quote_used', 'This transfer was already submitted.');
  if (now() > q.expires_at) throw new AppError(410, 'quote_expired', 'This review expired. Please check the details again.');
  const startAt = +b.startAt, endAt = b.endAt ? +b.endAt : null;
  if (!['once', 'weekly', 'monthly'].includes(b.frequency)) throw bad('frequency', 'Choose how often to send.');
  if (!startAt || startAt < now()) throw bad('start_date', 'Choose a date after today.');
  if (startAt > now() + 366 * 864e5) throw bad('start_date', 'The first transfer must be within a year.');
  if (endAt && (b.frequency === 'once' || endAt < startAt)) throw bad('end_date', 'The end date must be on or after the first transfer.');
  Auth.authorize(ctx, b);
  const p = JSON.parse(q.payload);
  Acc.owned(ctx.user.id, p.sourceAccountId);
  run('UPDATE transfer_quotes SET used_at = ? WHERE id = ?', now(), q.id);
  const sid = Pay.schedule(ctx.user.id, {
    kind: 'transfer', amountMinor: p.amountMinor, frequency: b.frequency, startAt,
    payload: { rail: p.rail, sourceAccountId: p.sourceAccountId, recipient: p.recipient, beneficiaryCreatedAt: p.beneficiaryCreatedAt, typedRecipient: !!p.typedRecipient, purpose: str(b.purpose, 40) || null, note: str(b.note, 80) || null, anchorDay: manilaDay(startAt), endAt }
  });
  audit('user', ctx.user.id, 'schedule.created', { targetType: 'schedule', targetId: sid, details: { kind: 'transfer', rail: p.rail, frequency: b.frequency } });
  Notif.notify(ctx.user.id, 'transaction', b.frequency === 'once' ? 'Transfer scheduled' : 'Repeating transfer set up',
    `${fmt(p.amountMinor)} to ${p.recipient.maskedName}${b.frequency === 'once' ? '' : b.frequency === 'weekly' ? ' every week' : ' every month'}, starting ${new Date(startAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' })}.`);
  return { id: sid };
});

// ----- cash in / out ------------------------------------------------------------------------
r.get('/api/cash/options', active, ctx => ({ cashIn: Pay.cashInMethods(), cashOut: Pay.cashOutMethods(), agents: Pay.cashAgents, linked: Pay.linkedAccounts(ctx.user.id), banks: BANKS, primary: Acc.view(Acc.primaryAccount(ctx.user.id)) }));
r.post('/api/cash/linked', active, ctx => {
  const bank = BANKS.find(b => b.code === ctx.body.bankCode);
  const n = String(ctx.body.accountNumber || '').replace(/\D/g, '');
  const q = nameInquiry(ctx.body.bankCode, n);
  if (!bank || !q.ok) throw bad('link_failed', q.error || 'Choose a bank.');
  Auth.authorize(ctx, ctx.body);
  insert('linked_bank_accounts', { id: id('lb_'), user_id: ctx.user.id, bank_code: bank.code, bank_name: bank.name, account_name: q.maskedName, account_number_masked: maskAcct(n), account_number_hash: hashSecret(n), created_at: now(), removed_at: null });
  Notif.notify(ctx.user.id, 'security', 'Bank account linked', `${bank.name} ${maskAcct(n)} can now be used to add money.`);
  return Pay.linkedAccounts(ctx.user.id);
});
r.del('/api/cash/linked/:id', active, ctx => { run('UPDATE linked_bank_accounts SET removed_at = ? WHERE id = ? AND user_id = ?', now(), ctx.params.id, ctx.user.id); return { ok: true }; });
r.post('/api/cash/in', active, limiter.money, ctx => {
  const key = idem(ctx);
  // Pulling from a linked bank moves money out of that account: PIN / biometrics plus a daily
  // cash-in limit (audit M29). An over-the-counter code moves nothing until cash is paid in.
  if (ctx.body.method === 'linked_bank') Auth.authorize(ctx, ctx.body);
  return Pay.cashIn({ user: ctx.user, method: ctx.body.method, accountId: ctx.body.accountId, amountMinor: amountFrom(ctx.body), linkedId: ctx.body.linkedId, idempotencyKey: key });
});
r.post('/api/cash/out', active, limiter.money, ctx => {
  const key = idem(ctx);
  const acct = String(ctx.body.accountNumber || '').replace(/\D/g, '');
  const replay = replayOf(ctx, key, amountFrom(ctx.body), t => ctx.body.method !== 'bank' || t.counterparty_detail === acct);
  if (replay) return replay;
  Auth.authorize(ctx, ctx.body);
  return Pay.cashOut({ user: ctx.user, session: ctx.session, method: ctx.body.method, accountId: ctx.body.accountId, amountMinor: amountFrom(ctx.body), bankCode: ctx.body.bankCode, accountNumber: String(ctx.body.accountNumber || '').replace(/\D/g, ''), accountName: str(ctx.body.accountName, 60), idempotencyKey: key });
});

// ----- bills --------------------------------------------------------------------------------
r.get('/api/bills/categories', active, () => Pay.BILLER_CATEGORIES);
r.get('/api/bills/billers', active, ctx => Pay.billers(ctx.query.category, ctx.query.q));
r.get('/api/bills/saved', active, ctx => Pay.savedBillers(ctx.user.id));
r.post('/api/bills/saved', active, ctx => ({ id: Pay.saveBiller(ctx.user.id, ctx.body.billerId, str(ctx.body.reference, 30).replace(/\s/g, ''), ctx.body.nickname) }));
r.del('/api/bills/saved/:id', active, ctx => { Pay.removeSavedBiller(ctx.user.id, ctx.params.id); return { ok: true }; });
r.post('/api/bills/validate', active, ctx => { const v = Pay.validateBill(ctx.body.billerId, ctx.body.reference); return { reference: v.reference, feeMinor: v.feeMinor, biller: v.biller.name }; });
r.post('/api/bills/pay', active, limiter.money, ctx => {
  const key = idem(ctx);
  const b = ctx.body;
  const replay = replayOf(ctx, key, amountFrom(b), t => meta(t).billerId === b.billerId);
  if (replay) return replay;
  Auth.authorize(ctx, ctx.body);
  return Pay.payBill({ user: ctx.user, session: ctx.session, accountId: b.accountId, billerId: b.billerId, reference: b.reference, amountMinor: amountFrom(b), idempotencyKey: key, save: !!b.save, nickname: b.nickname });
});
r.get('/api/bills/history', active, ctx => Pay.billHistory(ctx.user.id));
r.get('/api/schedules', active, ctx => Pay.schedules(ctx.user.id));
r.post('/api/schedules', active, ctx => {
  const b = ctx.body;
  Auth.authorize(ctx, b);
  const v = Pay.validateBill(b.billerId, b.reference);
  Acc.owned(ctx.user.id, b.accountId);
  // anchorDay keeps monthly bills on their day of the month (31st -> Feb 28 -> Mar 31), like transfers.
  const sid = Pay.schedule(ctx.user.id, { kind: 'bill', payload: { billerId: b.billerId, reference: v.reference, accountId: b.accountId, anchorDay: +b.startAt ? manilaDay(+b.startAt) : null }, amountMinor: amountFrom(b), frequency: b.frequency, startAt: b.startAt });
  audit('user', ctx.user.id, 'schedule.created', { targetType: 'schedule', targetId: sid });
  return { id: sid };
});
r.post('/api/schedules/:id/:action', active, ctx => {
  const map = { pause: 'paused', resume: 'active', cancel: 'cancelled' };
  if (!map[ctx.params.action]) throw notFound('Action');
  Pay.setScheduleStatus(ctx.user.id, ctx.params.id, map[ctx.params.action]); return Pay.schedules(ctx.user.id);
});

// ----- QR -------------------------------------------------------------------------------------
r.get('/api/qr/me', active, ctx => Pay.myQr(ctx.user));
r.post('/api/qr/request', active, ctx => Pay.myQr(ctx.user, { amountMinor: amountFrom(ctx.body), note: ctx.body.note }));
r.get('/api/qr/requests', active, ctx => Pay.paymentRequests(ctx.user.id));
r.post('/api/qr/resolve', active, limiter.money, ctx => Pay.resolveQr(ctx.user.id, ctx.body.payload));
r.post('/api/qr/pay', active, limiter.money, ctx => {
  const key = idem(ctx);
  const replay = replayOf(ctx, key, amountFrom(ctx.body));
  if (replay) return replay;
  Auth.authorize(ctx, ctx.body);
  return Pay.payQr({ user: ctx.user, session: ctx.session, accountId: ctx.body.accountId, payload: ctx.body.payload, amountMinor: amountFrom(ctx.body), idempotencyKey: key, note: str(ctx.body.note, 80) });
});

// ----- cards ----------------------------------------------------------------------------------
r.get('/api/cards', active, ctx => Cards.list(ctx.user.id));
r.get('/api/cards/:id', active, ctx => Cards.view(Cards.ownedCard(ctx.user.id, ctx.params.id)));
r.post('/api/cards/:id/reveal', active, limiter.reveal, ctx => { Auth.authorize(ctx, ctx.body); return Cards.reveal(ctx.user, ctx.params.id); });
// Activation proves possession of the physical card (its full number, never shown in the app before
// activation) and needs the banking PIN (`pin`); `cardPin` is the new card PIN (audit H3).
r.post('/api/cards/:id/activate', active, limiter.reveal, ctx => {
  Cards.assertActivatable(Cards.ownedCard(ctx.user.id, ctx.params.id));
  checkPin(ctx.body.cardPin);
  Auth.authorize(ctx, ctx.body);
  Cards.activate(ctx.user, ctx.params.id, { cardNumber: ctx.body.cardNumber, cardPin: ctx.body.cardPin });
  return Cards.view(Cards.ownedCard(ctx.user.id, ctx.params.id));
});
r.post('/api/cards/:id/freeze', active, ctx => { Auth.authorize(ctx, ctx.body); Cards.setFrozen(ctx.user, ctx.params.id, true); return Cards.view(Cards.ownedCard(ctx.user.id, ctx.params.id)); });
r.post('/api/cards/:id/unfreeze', active, ctx => { Auth.authorize(ctx, ctx.body); Cards.setFrozen(ctx.user, ctx.params.id, false); return Cards.view(Cards.ownedCard(ctx.user.id, ctx.params.id)); });
r.post('/api/cards/:id/pin', active, ctx => { Auth.authorize(ctx, ctx.body); checkPin(ctx.body.newPin); Cards.changePin(ctx.user, ctx.params.id, ctx.body.newPin); return { ok: true }; });
r.patch('/api/cards/:id/controls', active, ctx => {
  // Turning a control on or raising the daily limit widens what a stolen phone could spend, so it
  // needs PIN / biometrics. Turning things off stays one tap: that is how customers react to fraud (H2).
  if (Cards.loosens(Cards.ownedCard(ctx.user.id, ctx.params.id), ctx.body)) Auth.authorize(ctx, ctx.body);
  return Cards.setControls(ctx.user, ctx.params.id, ctx.body);
});
r.post('/api/cards/:id/replace', active, ctx => {
  Auth.authorize(ctx, ctx.body);
  if (!['damaged', 'lost', 'stolen'].includes(ctx.body.reason)) throw bad('reason', 'Tell us why you need a new card.');
  return Cards.replace(ctx.user, ctx.params.id, ctx.body.reason);
});
r.post('/api/cards/order-physical', active, ctx => { Auth.authorize(ctx, ctx.body); return Cards.orderPhysical(ctx.user, Acc.primaryAccount(ctx.user.id).id); });
r.get('/api/cards/:id/transactions', active, ctx => Cards.cardTransactions(ctx.user.id, ctx.params.id).map(Tx.view));

// ----- savings, analytics, budgets -------------------------------------------------------------
r.get('/api/savings', active, ctx => Sav.overview(ctx.user.id));
r.post('/api/savings/goals', active, ctx => Sav.createGoal(ctx.user, { name: ctx.body.name, targetMinor: amountFrom({ amount: ctx.body.target }), targetDate: ctx.body.targetDate, icon: ctx.body.icon }));
r.get('/api/savings/goals/:id', active, ctx => {
  const g = Sav.goalView(Sav.ownedGoal(ctx.user.id, ctx.params.id));
  g.activity = Tx.history(ctx.user.id, { accountId: g.accountId, limit: 20 }).items;
  return g;
});
r.patch('/api/savings/goals/:id', active, ctx => Sav.updateGoal(ctx.user, ctx.params.id, { name: ctx.body.name, targetMinor: ctx.body.target !== undefined ? amountFrom({ amount: ctx.body.target }) : undefined, targetDate: ctx.body.targetDate }));
r.post('/api/savings/goals/:id/deposit', active, limiter.money, ctx => Sav.addFunds(ctx.user, ctx.params.id, amountFrom(ctx.body), idem(ctx), ctx.body.fromAccountId, ctx.session));
r.post('/api/savings/goals/:id/withdraw', active, limiter.money, ctx => { const k = idem(ctx); Auth.authorize(ctx, ctx.body); return Sav.withdraw(ctx.user, ctx.params.id, amountFrom(ctx.body), k, ctx.body.toAccountId, ctx.session); });
// Setting up a recurring auto-save moves money later on its own: PIN / biometrics, checked after the
// new settings are validated. Turning it off needs no PIN (audit M29).
r.post('/api/savings/goals/:id/auto', active, ctx => Sav.setAuto(ctx.user, ctx.params.id, { enabled: !!ctx.body.enabled, amountMinor: ctx.body.enabled ? amountFrom(ctx.body) : 0, frequency: ctx.body.frequency }, () => Auth.authorize(ctx, ctx.body)));
r.post('/api/savings/goals/:id/close', active, ctx => { Auth.authorize(ctx, ctx.body); Sav.closeGoal(ctx.user, ctx.params.id, ctx.session); return { ok: true }; });

// ----- rewards ---------------------------------------------------------------------------------
r.get('/api/rewards', active, ctx => Rw.summary(ctx.user.id));
r.post('/api/rewards/redeem', active, limiter.money, ctx => Rw.redeem(ctx.user, { points: Number(ctx.body.points), accountId: ctx.body.accountId, idempotencyKey: idem(ctx) }));

// ----- money requests & bill splits ------------------------------------------------------------
r.get('/api/requests', active, ctx => Req.list(ctx.user.id));
r.post('/api/requests/check', active, limiter.lookup, ctx => ({ name: Req.resolvePerson(ctx.user.id, ctx.body.who).name }));
r.post('/api/requests', active, limiter.money, limiter.lookup, ctx => Req.create(ctx.user, { who: ctx.body.who, amountMinor: amountFrom(ctx.body), note: ctx.body.note }));
r.post('/api/requests/split', active, limiter.money, limiter.lookup, ctx => Req.split(ctx.user, { title: ctx.body.title, totalMinor: amountFrom(ctx.body), people: Array.isArray(ctx.body.people) ? ctx.body.people : [], includeMe: ctx.body.includeMe !== false }));
r.post('/api/requests/:id/pay', active, limiter.money, ctx => {
  const key = idem(ctx);
  const replay = replayOf(ctx, key, null, t => meta(t).moneyRequestId === ctx.params.id);
  if (replay) return replay;
  Auth.authorize(ctx, ctx.body);
  return Req.pay(ctx.user, ctx.params.id, { accountId: ctx.body.accountId, idempotencyKey: key, session: ctx.session });
});
r.post('/api/requests/:id/decline', active, ctx => Req.decline(ctx.user, ctx.params.id));
r.post('/api/requests/:id/cancel', active, ctx => Req.cancel(ctx.user, ctx.params.id));
r.post('/api/requests/:id/remind', active, ctx => Req.remind(ctx.user, ctx.params.id));

// ----- mobile load & data ----------------------------------------------------------------------
r.get('/api/load/catalog', active, ctx => Load.catalog(ctx.query.mobile, ctx.query.network));
r.get('/api/load/recent', active, ctx => ({ recent: Load.recent(ctx.user.id), history: Load.history(ctx.user.id), own: ctx.user.mobile }));
r.post('/api/load', active, limiter.money, ctx => {
  const key = idem(ctx);
  const replay = replayOf(ctx, key, null, t => meta(t).productCode === ctx.body.productCode && meta(t).mobile === String(ctx.body.mobile || '').replace(/[\s-]/g, '').replace(/^\+63/, '0'));
  if (replay) return replay;
  Auth.authorize(ctx, ctx.body);
  return Load.buy({ user: ctx.user, session: ctx.session, accountId: ctx.body.accountId, mobile: ctx.body.mobile, network: ctx.body.network, productCode: ctx.body.productCode, idempotencyKey: key });
});

// ----- time deposits ----------------------------------------------------------------------------
r.get('/api/deposits', active, ctx => ({ products: TD.products(), deposits: TD.list(ctx.user.id) }));
r.post('/api/deposits/estimate', active, ctx => TD.estimate(amountFrom(ctx.body), +ctx.body.months));
r.get('/api/deposits/:id', active, ctx => TD.view(TD.ownedDeposit(ctx.user.id, ctx.params.id)));
r.post('/api/deposits', active, limiter.money, ctx => {
  const key = idem(ctx);
  Auth.authorize(ctx, ctx.body);
  return TD.open(ctx.user, { sourceAccountId: ctx.body.sourceAccountId, payoutAccountId: ctx.body.payoutAccountId, amountMinor: amountFrom(ctx.body), months: +ctx.body.months, idempotencyKey: key, session: ctx.session });
});
r.post('/api/deposits/:id/break', active, limiter.money, ctx => { Auth.authorize(ctx, ctx.body); return TD.breakEarly(ctx.user, ctx.params.id, ctx.session); });
r.get('/api/analytics/spending', active, ctx => Rep.spending(ctx.user.id, { year: ctx.query.year ? +ctx.query.year : undefined, month: ctx.query.month !== undefined ? +ctx.query.month : undefined }));
r.get('/api/analytics/monthly', active, ctx => Rep.monthly(ctx.user.id, Math.min(+ctx.query.months || 6, 12)));
r.get('/api/budgets', active, ctx => ({ budgets: Rep.budgets(ctx.user.id), categories: Object.entries(Rep.CATEGORIES).map(([code, c]) => ({ code, ...c })) }));
r.put('/api/budgets/:category', active, ctx => { Rep.setBudget(ctx.user.id, ctx.params.category, Number(ctx.body.limit) ? amountFrom({ amount: ctx.body.limit }) : 0); return Rep.budgets(ctx.user.id); });

// ----- notifications ---------------------------------------------------------------------------
// unread: for the selected kind (tab); unreadAll: every kind (the bell badge) (audit M20).
r.get('/api/notifications', authed, ctx => ({ items: Notif.list(ctx.user.id, ctx.query.kind), unread: Notif.unreadCount(ctx.user.id, ctx.query.kind), unreadAll: Notif.unreadCount(ctx.user.id) }));
r.post('/api/notifications/:id/read', authed, ctx => { Notif.markRead(ctx.user.id, ctx.params.id); return { ok: true }; });
r.post('/api/notifications/read-all', authed, ctx => { Notif.markAllRead(ctx.user.id, ctx.body.kind); return { ok: true, unreadAll: Notif.unreadCount(ctx.user.id) }; });
const PREF_KEYS = ['push', 'email', 'sms', 'transaction_alerts', 'security_alerts', 'reminders', 'announcements', 'marketing'];
r.get('/api/notifications/prefs', authed, ctx => { const p = Notif.prefs(ctx.user.id); return Object.fromEntries(PREF_KEYS.map(k => [k, !!p[k]])); });
r.put('/api/notifications/prefs', authed, ctx => {
  const patch = Object.fromEntries(PREF_KEYS.filter(k => typeof ctx.body[k] === 'boolean').map(k => [k, ctx.body[k] ? 1 : 0]));
  if (patch.security_alerts === 0) throw bad('security_required', 'Security alerts cannot be turned off.');
  Notif.prefs(ctx.user.id); update('notification_prefs', ctx.user.id, patch, 'user_id');
  const p = Notif.prefs(ctx.user.id); return Object.fromEntries(PREF_KEYS.map(k => [k, !!p[k]]));
});

// ----- profile & security ----------------------------------------------------------------------
r.patch('/api/profile', active, ctx => {
  const b = ctx.body, patch = {};
  // Identity fields verified by KYC (name, birth date) cannot be self-edited; they need a support request.
  for (const [k, col, max] of [['addressLine', 'address_line', 120], ['barangay', 'barangay', 60], ['city', 'city', 60], ['province', 'province', 60], ['postalCode', 'postal_code', 4], ['employer', 'employer', 80], ['occupation', 'occupation', 60], ['gender', 'gender', 20]])
    if (b[k] !== undefined) patch[col] = str(b[k], max);
  if (patch.postal_code !== undefined && !/^\d{4}$/.test(patch.postal_code)) throw bad('postal_invalid', 'Postal codes have 4 digits.');
  if (patch.address_line === '' || patch.city === '') throw bad('address_required', 'Street and city are required.');
  if (b.incomeBand !== undefined) { if (!Kyc.INCOME_BANDS.includes(b.incomeBand)) throw bad('income_invalid', 'Choose an income range.'); patch.income_band = b.incomeBand; }
  if (b.employmentStatus !== undefined) { if (!['employed', 'self_employed', 'business_owner', 'student', 'retired', 'unemployed', 'ofw'].includes(b.employmentStatus)) throw bad('employment_invalid', 'Choose your employment status.'); patch.employment_status = b.employmentStatus; }
  if (b.sourceOfFunds !== undefined) { patch.source_of_funds = str(b.sourceOfFunds, 40); if (!patch.source_of_funds) throw bad('sof_required', 'Choose your source of funds.'); }
  if (typeof b.marketingConsent === 'boolean') patch.marketing_consent = b.marketingConsent ? 1 : 0;
  update('customer_profiles', ctx.user.id, { ...patch, updated_at: now() }, 'user_id');
  audit('user', ctx.user.id, 'profile.updated', { details: { fields: Object.keys(patch) } });
  return { ok: true };
});
const contactChanges = new Map();
r.post('/api/profile/contact/start', active, limiter.otp, ctx => {
  Auth.authorize(ctx, ctx.body);
  const type = ctx.body.type === 'email' ? 'email' : 'mobile';
  const value = type === 'email' ? normEmail(ctx.body.value) : normMobile(ctx.body.value);
  if (one(`SELECT id FROM users WHERE ${type} = ? AND id != ?`, value, ctx.user.id)) throw new AppError(409, 'in_use', `This ${type === 'email' ? 'email' : 'number'} is used by another account.`);
  const otp = Auth.issueOtp({ userId: ctx.user.id, channel: type === 'email' ? 'email' : 'sms', destination: value, purpose: 'change_' + type });
  contactChanges.set(otp.challengeId, { userId: ctx.user.id, type, value, exp: otp.expiresAt });
  return otp;
});
// A new code for a change already confirmed with the PIN: no second PIN prompt (audit L26).
r.post('/api/profile/contact/resend', active, limiter.otp, ctx => {
  const c = contactChanges.get(ctx.body.challengeId);
  if (!c || c.userId !== ctx.user.id || now() > c.exp + 10 * 60e3) throw bad('otp_invalid', 'Start again.');
  const otp = Auth.issueOtp({ userId: ctx.user.id, channel: c.type === 'email' ? 'email' : 'sms', destination: c.value, purpose: 'change_' + c.type });
  contactChanges.delete(ctx.body.challengeId);
  contactChanges.set(otp.challengeId, { ...c, exp: otp.expiresAt });
  return otp;
});
r.post('/api/profile/contact/verify', active, limiter.otp, ctx => {
  const c = contactChanges.get(ctx.body.challengeId);
  if (!c || c.userId !== ctx.user.id) throw bad('otp_invalid', 'Start again.');
  Auth.verifyOtp(ctx.body.challengeId, ctx.body.code, 'change_');
  contactChanges.delete(ctx.body.challengeId);
  const old = ctx.user[c.type];
  // Someone else may have registered / verified this contact since the code was sent: check again,
  // and turn a lost race on the UNIQUE index into the same clean 409 (audit L40).
  const inUse = () => new AppError(409, 'in_use', `This ${c.type === 'email' ? 'email' : 'number'} is used by another account.`);
  if (one(`SELECT id FROM users WHERE ${c.type} = ? AND id != ?`, c.value, ctx.user.id)) throw inUse();
  try { update('users', ctx.user.id, { [c.type]: c.value }); }
  catch (e) { if (/UNIQUE/i.test(e.message)) throw inUse(); throw e; }
  audit('user', ctx.user.id, 'profile.contact_changed', { details: { type: c.type } });
  Notif.notify(ctx.user.id, 'security', `${c.type === 'email' ? 'Email' : 'Mobile number'} changed`, `Your ${c.type} was changed. If this wasn't you, contact support now.`);
  if (old) insert('notification_outbox', { id: id('ob_'), user_id: ctx.user.id, channel: c.type === 'email' ? 'email' : 'sms', destination: old, subject: 'Contact details changed', body: 'Your contact details were changed. If this was not you, contact support.', status: 'sandboxed', created_at: now() });
  return { ok: true };
});
r.post('/api/security/password', authed, limiter.auth, ctx => {
  if (!verifySecret(ctx.body.current, ctx.user.password_hash)) throw new AppError(401, 'wrong_password', 'Your current password is incorrect.');
  checkPassword(ctx.body.next);
  if (ctx.body.next === ctx.body.current) throw bad('same_password', 'Choose a new password.');
  update('users', ctx.user.id, { password_hash: hashSecret(ctx.body.next) });
  Auth.revokeAllSessions(ctx.user.id, 'password_changed', ctx.session.id);
  audit('user', ctx.user.id, 'security.password_changed');
  Notif.notify(ctx.user.id, 'security', 'Password changed', 'Your password was changed and other devices were signed out.');
  return { ok: true };
});
// Checks the current PIN before the new one is chosen (audit L27). Wrong PINs count toward the lockout.
r.post('/api/security/pin/verify', authed, limiter.auth, ctx => { Auth.checkPinOrThrow(ctx.user, ctx.body.pin); return { ok: true }; });
r.post('/api/security/pin', authed, limiter.auth, ctx => {
  Auth.checkPinOrThrow(ctx.user, ctx.body.currentPin);
  checkPin(ctx.body.newPin);
  if (ctx.body.newPin !== ctx.body.confirm) throw bad('pin_mismatch', 'The new PINs do not match.');
  if (verifyPin(ctx.body.newPin, ctx.user.pin_hash)) throw bad('same_pin', 'Choose a new PIN.');
  update('users', ctx.user.id, { pin_hash: hashPin(ctx.body.newPin) });
  audit('user', ctx.user.id, 'security.pin_changed');
  Notif.notify(ctx.user.id, 'security', 'Banking PIN changed', 'Your 6-digit banking PIN was changed.');
  return { ok: true };
});
r.get('/api/security', authed, ctx => {
  const dev = Auth.deviceRow(ctx.user.id, ctx.session.device_id);
  return {
    biometricOnThisDevice: !!dev?.biometric_key_hash, thisDeviceId: ctx.session.device_id,
    devices: Auth.listDevices(ctx.user.id).map(d => ({ id: d.id, name: d.name, current: d.device_id === ctx.session.device_id, biometric: !!d.biometric, trustedAt: d.trusted_at, lastSeenAt: d.last_seen_at })),
    sessions: Auth.activeSessions(ctx.user.id).map(s => ({ id: s.id, deviceName: s.device_name, ip: s.ip, createdAt: s.created_at, lastSeenAt: s.last_seen_at, current: s.id === ctx.session.id })),
    recent: all("SELECT action, ip, created_at createdAt FROM audit_logs WHERE actor_id = ? AND (action LIKE 'auth.%' OR action LIKE 'security.%') ORDER BY created_at DESC LIMIT 10", ctx.user.id)
  };
});
r.post('/api/security/biometric', authed, ctx => {
  if (ctx.body.enabled) { Auth.checkPinOrThrow(ctx.user, ctx.body.pin); return Auth.biometricEnable(ctx.user, ctx.session.device_id); }
  Auth.biometricDisable(ctx.user, ctx.session.device_id); audit('user', ctx.user.id, 'security.biometric_disabled'); return { ok: true };
});
r.del('/api/security/devices/:id', authed, ctx => {
  const d = one('SELECT * FROM trusted_devices WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id);
  if (!d) throw notFound('Device');
  if (d.device_id === ctx.session.device_id) throw bad('current_device', 'Sign out instead of removing the device you are using.');
  update('trusted_devices', d.id, { revoked_at: now(), biometric_key_hash: null });
  run("UPDATE sessions SET revoked_at = ?, revoke_reason = 'device_removed' WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL", now(), ctx.user.id, d.device_id);
  audit('user', ctx.user.id, 'security.device_removed', { targetType: 'device', targetId: d.id });
  return { ok: true };
});
r.del('/api/security/sessions/:id', authed, ctx => {
  const s = one('SELECT * FROM sessions WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id);
  if (!s) throw notFound('Session');
  Auth.revokeSession(s.id, 'revoked_by_user'); return { ok: true };
});
r.get('/api/limits', active, ctx => Object.keys(config.limits).map(c => ({ ...Risk.limitsFor(ctx.user.id, c), usedMinor: Risk.usedToday(ctx.user.id, c) })));
r.put('/api/limits/:channel', active, ctx => {
  const l = Risk.limitsFor(ctx.user.id, ctx.params.channel);
  if (!l) throw notFound('Limit');
  const daily = amountFrom({ amount: ctx.body.daily });
  if (daily < 100_000) throw bad('below_min', 'Daily limits start at ₱1,000.');
  if (daily > l.maxDailyMinor) throw bad('above_max', 'To raise a limit above the default, send a limit increase request to support.');
  Auth.authorize(ctx, ctx.body);
  run('INSERT INTO transaction_limits (user_id, channel, per_txn_minor, daily_minor) VALUES (?,?,?,?) ON CONFLICT(user_id, channel) DO UPDATE SET per_txn_minor = excluded.per_txn_minor, daily_minor = excluded.daily_minor',
    ctx.user.id, ctx.params.channel, Math.min(l.maxPerTxnMinor, daily), daily);
  audit('user', ctx.user.id, 'limits.changed', { details: { channel: ctx.params.channel, daily } });
  return Risk.limitsFor(ctx.user.id, ctx.params.channel);
});

// ----- support -----------------------------------------------------------------------------
r.get('/api/support/tickets', authed, ctx => all('SELECT id, reference, category, subject, status, resolution, created_at createdAt, updated_at updatedAt, transaction_id transactionId FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC', ctx.user.id));
r.post('/api/support/tickets', authed, rateLimit('ticket', 5, 3600e3), ctx => {
  const b = ctx.body;
  const cats = ['general', 'dispute', 'unauthorized', 'card', 'technical', 'limit_increase'];
  if (!cats.includes(b.category)) throw bad('category', 'Choose a topic.');
  const subject = str(b.subject, 80), message = str(b.message, 1000);
  if (subject.length < 3 || message.length < 10) throw bad('message', 'Tell us a bit more (at least 10 characters).');
  let txId = null;
  if (b.transactionId) { const t = one('SELECT id FROM transactions WHERE id = ? AND user_id = ?', b.transactionId, ctx.user.id); if (!t) throw notFound('Transaction'); txId = t.id; }
  const t = { id: id('tk_'), reference: reference('TK'), user_id: ctx.user.id, transaction_id: txId, category: b.category, subject, message, status: 'open', resolution: null, created_at: now(), updated_at: now() };
  insert('support_tickets', t);
  if (b.category === 'unauthorized') Notif.notify(ctx.user.id, 'security', 'Report received', `We are investigating ref ${t.reference}. Freeze your card now if it may be compromised.`);
  audit('user', ctx.user.id, 'support.ticket_created', { targetType: 'ticket', targetId: t.id, details: { category: b.category } });
  return { reference: t.reference, id: t.id };
});
r.post('/api/privacy/export', active, ctx => {
  // One open request at a time: repeated taps return the open one (audit L30).
  const open = one("SELECT reference FROM support_tickets WHERE user_id = ? AND subject = 'Data access request (Data Privacy Act)' AND status NOT IN ('resolved','closed') ORDER BY created_at DESC LIMIT 1", ctx.user.id);
  if (open) return { reference: open.reference, existing: true };
  const t = { id: id('tk_'), reference: reference('TK'), user_id: ctx.user.id, transaction_id: null, category: 'general', subject: 'Data access request (Data Privacy Act)', message: 'Customer requested a copy of personal data held.', status: 'open', resolution: null, created_at: now(), updated_at: now() };
  insert('support_tickets', t); return { reference: t.reference };
});

// ----- sandbox tools (only mounted when APP_MODE=sandbox) --------------------------------------
/** Largest simulated incoming transfer per call (₱100,000), so the test tools cannot mint absurd sums (P2). */
export const SANDBOX_INCOMING_MAX_MINOR = 10_000_000;
/** Optional Idempotency-Key on sandbox money tools: honoured when sent (the app always sends one). */
const optionalIdem = ctx => (ctx.req.headers['idempotency-key'] ? idem(ctx) : null);
/** Registers the sandbox-only endpoints on `r`, and nothing at all unless cfg.sandbox (audit P2).
 *  Returns whether they were mounted. */
export function mountSandbox(r, cfg = config) {
  if (!cfg.sandbox) return false;
  r.get('/api/sandbox/merchants', active, () => all('SELECT name, city, category, account_ref, mcc FROM merchants').map(m => ({ name: m.name, city: m.city, category: m.category, payload: Pay.__qr(m) })));
  // Stand-in for reading the physical card that arrives by post (there is no real card in the
  // sandbox), like the sandbox one-time codes. Not mounted outside sandbox mode.
  r.post('/api/sandbox/card-letter/:id', active, limiter.reveal, ctx => {
    const c = Cards.ownedCard(ctx.user.id, ctx.params.id);
    Cards.assertActivatable(c);
    return { cardNumber: decrypt(c.pan_enc) };
  });
  r.post('/api/sandbox/card-purchase', active, limiter.money, ctx => {
    const key = optionalIdem(ctx), amountMinor = amountFrom(ctx.body);
    const replay = key && replayOf(ctx, key, amountMinor, t => meta(t).cardId === ctx.body.cardId);
    if (replay) return replay;
    return Cards.authorizePurchase(ctx.user, ctx.body.cardId, { amountMinor, merchant: str(ctx.body.merchant, 40) || 'Online store', channel: ctx.body.channel || 'online', international: !!ctx.body.international, session: ctx.session, idempotencyKey: key });
  });
  r.post('/api/sandbox/otc-confirm/:id', active, ctx => Pay.confirmOtcCashIn(ctx.user.id, ctx.params.id));
  r.post('/api/sandbox/incoming', active, limiter.money, ctx => {
    const key = optionalIdem(ctx), amountMinor = amountFrom(ctx.body);
    if (amountMinor > SANDBOX_INCOMING_MAX_MINOR) throw bad('sandbox_cap', `Simulated transfers are capped at ${fmt(SANDBOX_INCOMING_MAX_MINOR)} per call.`);
    const replay = key && replayOf(ctx, key, amountMinor);
    if (replay) return replay;
    return Tx.receiveMoney({ user: ctx.user, dest: Acc.primaryAccount(ctx.user.id), type: 'transfer_in', rail: 'instapay', category: 'income', amountMinor, counterpartyName: str(ctx.body.from, 40) || 'Payroll Inc.', debitCode: 'SETTLEMENT', idempotencyKey: key });
  });
  return true;
}
mountSandbox(r);
