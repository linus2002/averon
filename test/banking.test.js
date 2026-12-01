// Core banking tests: ledger consistency, transfers, idempotency, insufficient funds, limits,
// fees, external rail outcomes, reversals, interest, authorization, sessions and QR validation.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup, key } from './helpers.js';

let h, alex, maya, acc, mayaAcc;
before(async () => {
  h = await setup();
  alex = await h.login();
  maya = await h.login('09179876543');
  acc = (await h.call('GET', '/api/accounts', null, { token: alex })).body;
  mayaAcc = (await h.call('GET', '/api/accounts', null, { token: maya })).body;
});
after(() => h.close());
// Each test starts outside the fraud engine's 10-minute velocity window (6 outgoing payments).
beforeEach(() => { h.db.run('UPDATE transactions SET created_at = created_at - 900000'); });

const trial = async () => (await import('../server/engines/ledger.js')).trialBalance();
const quote = (body, token = alex) => h.call('POST', '/api/transfers/quote', body, { token });
const send = (quoteId, idem, extra = {}, token = alex) => h.call('POST', '/api/transfers', { quoteId, pin: '147258', ...extra }, { token, idem });
const bal = async (token, i = 0) => (await h.call('GET', '/api/accounts', null, { token })).body[i];

test('C1: malformed URLs and path tricks get a clean error and never stop the server', async () => {
  const base = h.base;
  const raw = async p => { const r = await fetch(base + p); return r.status; };
  assert.equal(await raw('/%E0%A4%A'), 200, 'malformed path without a file extension falls back to the app shell');
  assert.equal(await raw('/js/%ZZapp.js'), 404);
  assert.equal(await raw('/api/accounts/%ZZ'), 400, 'malformed API address is rejected before anything else runs');
  const tok = alex;
  const r = await fetch(base + '/api/accounts/%E0%A4%A', { headers: { authorization: 'Bearer ' + tok } });
  assert.equal(r.status, 400, 'malformed route parameter');
  assert.equal((await r.json()).error.code, 'bad_request');
  assert.equal(await raw('/%2e%2e%2fpackage.json'), 404, 'cannot escape the public folder');
  assert.equal(await raw('/%2e%2e%5cserver%5cconfig.js'), 404);
  assert.equal(await raw('/index.html%00.js'), 404, 'null byte');
  // still alive and serving
  assert.equal(await raw('/'), 200);
  assert.equal((await h.call('GET', '/api/accounts', null, { token: tok })).status, 200);
});

test('C2: a customer in manual KYC review cannot edit, resubmit or be auto-approved; only staff can decide', async () => {
  const Kyc = await import('../server/engines/kyc.js');
  const dev = 'kyc-test-' + Date.now();
  const reg = await h.call('POST', '/api/auth/register', { mobile: '09175550199', email: 'c2.test@example.test', password: 'Sandbox1234', acceptTerms: true, deviceId: dev, deviceName: 'Test' });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  const tok = reg.body.accessToken;
  const call = (m, p, b) => h.call(m, p, b, { token: tok });
  // registration already sent the SMS code. Requesting the email code first means verifying the SMS
  // code hits the email resend cooldown: that must not turn a correct SMS code into an error.
  const emailOtp = (await call('POST', '/api/onboarding/otp/send', { channel: 'email' })).body;
  const vs = await call('POST', '/api/onboarding/otp/verify', { challengeId: reg.body.otp.challengeId, code: reg.body.otp.sandboxCode });
  assert.equal(vs.status, 200, JSON.stringify(vs.body)); assert.equal(vs.body.verified, 'mobile');
  assert.equal((await call('POST', '/api/onboarding/otp/verify', { challengeId: emailOtp.challengeId, code: emailOtp.sandboxCode })).status, 200);
  assert.equal((await call('POST', '/api/onboarding/otp/verify', { code: '123456' })).body.error.code, 'otp_invalid', 'missing challenge id is a clean 4xx, not a 500');
  assert.equal((await call('PUT', '/api/onboarding/personal', { firstName: 'Carla', lastName: 'Reyes', birthDate: '1990-04-02', nationality: 'Filipino', gender: 'female' })).status, 200);
  assert.equal((await call('PUT', '/api/onboarding/address', { addressLine: '1 Rizal St', barangay: 'Poblacion', city: 'Makati', province: 'Metro Manila', postalCode: '1210' })).status, 200);
  assert.equal((await call('PUT', '/api/onboarding/employment', { employmentStatus: 'employed', occupation: 'Engineer', employer: 'Acme', incomeBand: '₱30,001 – ₱60,000', sourceOfFunds: 'salary' })).status, 200);
  const img = 'data:image/png;base64,iVBORw0KGgo=';
  // An ID ending in 999 makes the sandbox e-KYC provider ask for a manual review.
  assert.equal((await call('PUT', '/api/onboarding/identity', { idType: 'philsys', idNumber: '1234567890999', frontImage: img })).status, 200);
  assert.equal((await call('PUT', '/api/onboarding/selfie', { frames: [img, img] })).status, 200);
  assert.equal((await call('PUT', '/api/onboarding/pin', { pin: '491726', confirm: '491726' })).status, 200);
  assert.equal((await call('POST', '/api/onboarding/biometric', { enabled: false })).status, 200);
  assert.equal((await call('POST', '/api/onboarding/submit')).status, 200);
  const uid = reg.body.user.id;
  h.db.run("UPDATE kyc_verifications SET updated_at = updated_at - 10000 WHERE user_id = ?", uid);
  Kyc.processDecisions();
  assert.equal(h.db.one('SELECT status FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC', uid).status, 'manual_review');
  assert.ok(h.db.one("SELECT id FROM compliance_reviews WHERE user_id = ? AND status = 'open'", uid));

  // the attack: change the ID to a clean one and resubmit
  const edit = await call('PUT', '/api/onboarding/identity', { idType: 'philsys', idNumber: '1234567890123', frontImage: img });
  assert.equal(edit.status, 409); assert.equal(edit.body.error.code, 'under_review');
  assert.equal((await call('PUT', '/api/onboarding/personal', { firstName: 'Other', lastName: 'Name', birthDate: '1990-04-02', nationality: 'Filipino' })).body.error.code, 'under_review');
  assert.equal((await call('POST', '/api/onboarding/submit')).body.error.code, 'under_review');
  // engine-level guards, even if a route check were ever missed
  assert.throws(() => Kyc.submit(h.db.one('SELECT * FROM users WHERE id = ?', uid)), e => e.code === 'already_submitted');
  Kyc.applyDecision(uid, 'approved', null); // an automated approval while the review is open
  assert.equal(h.db.one('SELECT status FROM users WHERE id = ?', uid).status, 'pending_review', 'auto-approval is blocked');
  assert.equal(h.db.one('SELECT COUNT(*) n FROM bank_accounts WHERE user_id = ?', uid).n, 0, 'no accounts opened');
  // a checker approves after review: the customer becomes active
  const ck = (await h.call('POST', '/admin/api/login', { email: 'checker@bank.test', password: 'AdminSandbox123' })).body.token;
  const rv = h.db.one("SELECT id FROM compliance_reviews WHERE user_id = ? AND status = 'open'", uid);
  assert.equal((await h.call('POST', '/admin/api/reviews/' + rv.id + '/decide', { decision: 'approve', notes: 'ID checked manually' }, { token: ck })).status, 200);
  assert.equal(h.db.one('SELECT status FROM users WHERE id = ?', uid).status, 'active');
  assert.equal(h.db.one('SELECT COUNT(*) n FROM bank_accounts WHERE user_id = ?', uid).n, 2);
});

test('C3: sanctions screening uses the full recipient name on every payment path', async () => {
  const { screenName } = await import('../server/engines/risk.js');
  // matching ignores case, accents, punctuation and word order; masked names cannot match; no false positives
  for (const n of ['Juan Dela Cruz Sanctioned', 'DELA CRUZ, Juan (sanctioned)', 'juan  dela-cruz SANCTIONED', 'Juán Dela Cruz Sanctioned']) assert.ok(screenName(n), n);
  for (const n of ['Juan D.', 'J••• D••• C•••', 'Juan Dela Paz', 'Maria Santos', '', null]) assert.equal(screenName(n), null, String(n));

  const a0 = await bal(alex);
  // typed InstaPay recipient: display name is masked, screening uses the bank-confirmed full name
  const q = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401929999', amount: '100.00' });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const s = await send(q.body.quoteId, key());
  assert.equal(s.body.status, 'failed', 'sanctioned recipient is declined');
  assert.match(s.body.failureReason, /security checks/, 'generic reason; the customer is not told why');
  assert.ok(h.db.one("SELECT id FROM risk_events WHERE transaction_id = ? AND rule = 'watchlist_recipient'", s.body.id), 'staff can see the hit');
  // bank cash-out: the name the customer types is ignored; the bank-confirmed name is screened
  const co = await h.call('POST', '/api/cash/out', { method: 'bank', accountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401929999', accountName: 'Totally Fine Name', amount: '200.00', pin: '147258' }, { token: alex, idem: key() });
  assert.equal(co.body.status, 'failed', JSON.stringify(co.body));
  assert.notEqual(co.body.counterpartyName, 'Totally Fine Name');
  // unknown account: refused before any money moves
  assert.equal((await h.call('POST', '/api/cash/out', { method: 'bank', accountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401920000', amount: '200.00', pin: '147258' }, { token: alex, idem: key() })).body.error.code, 'recipient_not_found');
  // no money moved and no hold left behind
  const a1 = await bal(alex);
  assert.equal(a1.currentMinor, a0.currentMinor);
  assert.equal(a1.availableMinor, a0.availableMinor);
  // a normal recipient still goes through
  const ok = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401928374', amount: '100.00' });
  assert.notEqual((await send(ok.body.quoteId, key())).body.status, 'failed');
});

test('seeded ledger is balanced and balances are derived from postings', async () => {
  const t = await trial();
  assert.equal(t.balanced, true);
  assert.equal(t.debits, t.credits);
  assert.ok(acc[0].currentMinor > 0);
});

test('on-us transfer moves money atomically and both sides see it', async () => {
  const a0 = await bal(alex), m0 = await bal(maya);
  const q = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '123.45' });
  assert.equal(q.status, 200);
  const r = await send(q.body.quoteId, key());
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'completed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 12345);
  assert.equal((await bal(maya)).currentMinor, m0.currentMinor + 12345);
  const hist = await h.call('GET', '/api/transactions?limit=1', null, { token: maya });
  assert.equal(hist.body.items[0].type, 'transfer_in');
  assert.equal((await trial()).balanced, true);
});

test('idempotency: the same key never moves money twice', async () => {
  const a0 = await bal(alex);
  const q = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401928374', amount: '50.00' });
  const k = key();
  const r1 = await send(q.body.quoteId, k);
  const r2 = await send(q.body.quoteId, k);
  assert.equal(r1.body.id, r2.body.id);
  assert.equal(r2.body.replayed, true);
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 5000 - 1500, 'amount + ₱15 InstaPay fee once');
});

test('duplicate payment within two minutes asks for confirmation', async () => {
  const body = { rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '77.00' };
  await send((await quote(body)).body.quoteId, key());
  const q2 = await quote(body);
  const r = await send(q2.body.quoteId, key());
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'possible_duplicate');
  const ok = await send(q2.body.quoteId, key(), { allowDuplicate: true });
  assert.equal(ok.body.status, 'completed');
});

test('insufficient funds is rejected before any posting', async () => {
  const before = await trial();
  const r = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '99999999.00' });
  assert.equal(r.status, 422);
  assert.ok(['insufficient_funds', 'limit_per_txn'].includes(r.body.error.code));
  assert.equal((await trial()).debits, before.debits);
});

test('per-transaction limit enforced for InstaPay (₱50,000)', async () => {
  const r = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401928374', amount: '50000.01' });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'limit_per_txn');
});

test('rail decline releases held funds; pending keeps a hold until settlement', async () => {
  const a0 = await bal(alex);
  const qf = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BDO', accountNumber: '5501928374', amount: '10.13' });
  const f = await send(qf.body.quoteId, key());
  assert.equal(f.body.status, 'failed');
  const a1 = await bal(alex);
  assert.equal(a1.availableMinor, a0.availableMinor, 'failed transfer releases the hold');
  const qp = await quote({ rail: 'pesonet', sourceAccountId: acc[0].id, bankCode: 'BDO', accountNumber: '5501928374', amount: '20.00' });
  const p = await send(qp.body.quoteId, key());
  assert.equal(p.body.status, 'processing');
  const a2 = await bal(alex);
  assert.equal(a2.heldMinor, 2000 + 1000);
  assert.equal(a2.currentMinor, a1.currentMinor, 'nothing posted yet');
  h.db.run('UPDATE external_settlements SET settle_after = 1 WHERE transaction_id = ?', p.body.id);
  (await import('../server/engines/transactions.js')).settlePending();
  const a3 = await bal(alex);
  assert.equal(a3.heldMinor, 0);
  assert.equal(a3.currentMinor, a1.currentMinor - 3000);
  assert.equal((await trial()).balanced, true);
});

test('wrong PIN is rejected and counted; correct PIN still works', async () => {
  const q = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '5.00' });
  const r = await h.call('POST', '/api/transfers', { quoteId: q.body.quoteId, pin: '000000' }, { token: alex, idem: key() });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'wrong_pin');
  assert.equal(r.body.error.attemptsLeft, 4);
  assert.equal((await send(q.body.quoteId, key())).body.status, 'completed');
});

test('ownership: a customer cannot read or debit another customer’s account', async () => {
  const r = await h.call('GET', '/api/accounts/' + mayaAcc[0].id, null, { token: alex });
  assert.equal(r.status, 403);
  const q = await quote({ rail: 'lux', sourceAccountId: mayaAcc[0].id, mobile: '09171234567', amount: '1.00' });
  assert.equal(q.status, 403);
  const t = await h.call('GET', '/api/transactions?limit=1', null, { token: maya });
  const other = await h.call('GET', '/api/transactions/' + t.body.items[0].id, null, { token: alex });
  assert.equal(other.status, 404);
});

test('unauthenticated and revoked sessions are refused', async () => {
  assert.equal((await h.call('GET', '/api/dashboard')).status, 401);
  const t = await h.login();
  await h.call('POST', '/api/auth/logout', {}, { token: t });
  const r = await h.call('GET', '/api/dashboard', null, { token: t });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'session_revoked');
});

test('idle sessions expire', async () => {
  const t = await h.login();
  h.db.run("UPDATE sessions SET last_seen_at = last_seen_at - 3600000 WHERE revoked_at IS NULL");
  const r = await h.call('GET', '/api/dashboard', null, { token: t });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'session_expired');
  alex = await h.login(); maya = await h.login('09179876543');
});

test('login lockout after repeated wrong passwords', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await h.call('POST', '/api/auth/login', { identifier: '09179876543', password: 'wrong-pass-1', deviceId: 'lockout-test-device-1' })).status, 401);
  const r = await h.call('POST', '/api/auth/login', { identifier: '09179876543', password: 'wrong-pass-1', deviceId: 'lockout-test-device-1' });
  assert.equal(r.status, 423);
  h.db.run("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE mobile = '+639179876543'");
});

test('reversal posts mirror entries and restores both balances', async () => {
  const q = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '40.00' });
  const t = (await send(q.body.quoteId, key())).body;
  const a0 = await bal(alex), m0 = await bal(maya);
  const { reverseTransaction } = await import('../server/engines/transactions.js');
  const r = reverseTransaction(t.id, 'test reversal');
  assert.equal(r.status, 'reversed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor + 4000);
  assert.equal((await bal(maya)).currentMinor, m0.currentMinor - 4000);
  assert.throws(() => reverseTransaction(t.id, 'again'));
  assert.equal((await trial()).balanced, true);
});

test('ledger postings are immutable', () => {
  assert.throws(() => h.db.run('UPDATE ledger_postings SET amount_minor = 1'), /immutable/);
  assert.throws(() => h.db.run('DELETE FROM journal_entries'), /immutable/);
  assert.throws(() => h.db.run('DELETE FROM audit_logs'), /append-only/);
});

test('unbalanced journal entries are refused', async () => {
  const L = await import('../server/engines/ledger.js');
  assert.throws(() => L.post({ description: 'bad', lines: [{ account: L.sys('SETTLEMENT'), debit: 100 }, { account: L.sys('FEE_REVENUE'), credit: 99 }] }), /unbalanced/);
});

test('interest accrual: actual/365 with 20% final tax, idempotent per day', async () => {
  const S = await import('../server/engines/savings.js');
  const sav = (await bal(alex, 1));
  const n1 = S.accrueInterest('2099-01-01');
  const n2 = S.accrueInterest('2099-01-01');
  assert.ok(n1 > 0); assert.equal(n2, 0);
  const rec = h.db.one("SELECT * FROM interest_records WHERE account_id = ? AND period_date = '2099-01-01'", sav.id);
  assert.equal(rec.gross_minor, Math.floor(rec.balance_minor * 325 / 10000 / 365));
  assert.equal(rec.tax_minor, Math.floor(rec.gross_minor * 0.2));
  assert.equal(rec.net_minor, rec.gross_minor - rec.tax_minor);
  assert.equal((await trial()).balanced, true);
});

test('bill payment validates reference and charges biller fee', async () => {
  const billers = (await h.call('GET', '/api/bills/billers?category=electricity', null, { token: alex })).body;
  const coop = billers.find(b => b.feeMinor > 0);
  const bad = await h.call('POST', '/api/bills/validate', { billerId: coop.id, reference: '12' }, { token: alex });
  assert.equal(bad.status, 422);
  const a0 = await bal(alex);
  const r = await h.call('POST', '/api/bills/pay', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '100.00', pin: '147258' }, { token: alex, idem: key() });
  assert.equal(r.body.status, 'completed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 10000 - coop.feeMinor);
});

test('QR Ph: CRC tamper detection and merchant payment', async () => {
  const QR = await import('../server/lib/qrph.js');
  const p = QR.encode({ kind: 'merchant', accountRef: 'MRC0001', name: 'Kape Corner', city: 'Quezon City', mcc: '5814' });
  assert.equal(QR.parse(p).ok, true);
  assert.equal(QR.parse(p.slice(0, 20) + 'X' + p.slice(21)).ok, false);
  const r = await h.call('POST', '/api/qr/pay', { accountId: acc[0].id, payload: p, amount: '25.00', pin: '147258' }, { token: alex, idem: key() });
  assert.equal(r.body.status, 'completed');
  assert.equal(r.body.counterpartyName, 'Kape Corner');
});

test('card controls decline before any money moves', async () => {
  const cards = (await h.call('GET', '/api/cards', null, { token: alex })).body;
  const v = cards.find(c => c.kind === 'virtual');
  const intl = await h.call('POST', '/api/sandbox/card-purchase', { cardId: v.id, amount: '10.00', merchant: 'Shop', international: true }, { token: alex });
  assert.equal(intl.status, 402);
  await h.call('POST', `/api/cards/${v.id}/freeze`, { pin: '147258' }, { token: alex });
  const frozen = await h.call('POST', '/api/sandbox/card-purchase', { cardId: v.id, amount: '10.00', merchant: 'Shop' }, { token: alex });
  assert.equal(frozen.status, 402);
  assert.match(frozen.body.error.message, /frozen/);
  await h.call('POST', `/api/cards/${v.id}/unfreeze`, { pin: '147258' }, { token: alex });
  const ok = await h.call('POST', '/api/sandbox/card-purchase', { cardId: v.id, amount: '10.00', merchant: 'Shop' }, { token: alex });
  assert.equal(ok.body.status, 'completed');
});

test('concurrent transfers cannot overdraw the account', async () => {
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'Race test', target: '1000' }, { token: alex })).body;
  await h.call('POST', `/api/savings/goals/${goal.id}/deposit`, { amount: '100.00' }, { token: alex, idem: key() });
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    h.call('POST', `/api/savings/goals/${goal.id}/withdraw`, { amount: '30.00', pin: '147258' }, { token: alex, idem: key() })));
  const ok = results.filter(r => r.status === 200 && r.body.status === 'completed').length;
  assert.equal(ok, 3, 'only ₱90 of ₱100 can leave in ₱30 steps');
  const g = (await h.call('GET', `/api/savings/goals/${goal.id}`, null, { token: alex })).body;
  assert.equal(g.savedMinor, 1000);
});

test('maker-checker: maker cannot approve own request; checker can', async () => {
  const mk = (await h.call('POST', '/admin/api/login', { email: 'maker@bank.test', password: 'AdminSandbox123' })).body.token;
  const ck = (await h.call('POST', '/admin/api/login', { email: 'checker@bank.test', password: 'AdminSandbox123' })).body.token;
  const req = await h.call('POST', '/admin/api/approvals', { action: 'set_fee', reason: 'Promo fee change', payload: { channel: 'pesonet', feeMinor: 500 } }, { token: mk });
  assert.equal(req.status, 200);
  assert.equal((await h.call('POST', `/admin/api/approvals/${req.body.id}/decide`, { decision: 'approve' }, { token: mk })).status, 403);
  assert.equal((await h.call('POST', `/admin/api/approvals/${req.body.id}/decide`, { decision: 'approve' }, { token: ck })).body.status, 'approved');
  const o = (await h.call('GET', '/api/transfers/options', null, { token: alex })).body;
  assert.equal(o.rails.find(r => r.code === 'pesonet').feeMinor, 500);
});

test('back office: settings, customer limits via maker-checker, sign out', async () => {
  const mk = (await h.call('POST', '/admin/api/login', { email: 'maker@bank.test', password: 'AdminSandbox123' })).body.token;
  const ck = (await h.call('POST', '/admin/api/login', { email: 'checker@bank.test', password: 'AdminSandbox123' })).body.token;
  assert.equal((await h.call('GET', '/admin/api/me', null, { token: mk })).body.role, 'maker');
  const s = (await h.call('GET', '/admin/api/settings', null, { token: mk })).body;
  assert.ok(s.fees.find(f => f.channel === 'instapay') && s.limitChannels.find(l => l.channel === 'instapay'));
  const cust = (await h.call('GET', '/admin/api/customers?q=09171234567', null, { token: mk })).body[0];
  const bad = await h.call('POST', '/admin/api/approvals', { action: 'set_customer_limit', reason: 'Too high', payload: { userId: cust.id, channel: 'instapay', dailyMinor: 999_999_999_00 } }, { token: mk });
  assert.equal(bad.status, 422);
  const unknown = await h.call('POST', '/admin/api/approvals', { action: 'set_fee', reason: 'Bad channel', payload: { channel: 'nope', feeMinor: 1 } }, { token: mk });
  assert.equal(unknown.status, 422);
  const req = await h.call('POST', '/admin/api/approvals', { action: 'set_customer_limit', reason: 'Customer request', payload: { userId: cust.id, channel: 'instapay', dailyMinor: 2_000_000, perTxnMinor: 1_000_000 } }, { token: mk });
  assert.equal((await h.call('POST', `/admin/api/approvals/${req.body.id}/decide`, { decision: 'approve' }, { token: ck })).body.status, 'approved');
  const d = (await h.call('GET', '/admin/api/customers/' + cust.id, null, { token: ck })).body;
  assert.equal(d.limits.find(l => l.channel === 'instapay').dailyMinor, 2_000_000);
  assert.equal((await h.call('POST', '/admin/api/logout', {}, { token: mk })).status, 200);
  assert.equal((await h.call('GET', '/admin/api/me', null, { token: mk })).status, 401);
});

test('repeating transfers: schedule, send on the due date, keep the day of month, skip on short balance', async () => {
  const Pay = await import('../server/engines/payments.js');
  const { goalDeposit } = await import('../server/engines/savings.js');
  const day = 864e5, startAt = Date.now() + 2 * day;
  const body = { rail: 'lux', sourceAccountId: acc[0].id, accountNumber: mayaAcc[0].number, amount: '250.00' };
  // a schedule quote cannot be used to send now
  const sq = await quote({ ...body, forSchedule: true });
  assert.equal(sq.status, 200);
  assert.equal((await send(sq.body.quoteId, key())).body.error.code, 'quote_for_schedule');
  // invalid dates are rejected, then a valid monthly schedule is saved
  assert.equal((await h.call('POST', '/api/transfers/schedule', { quoteId: sq.body.quoteId, frequency: 'monthly', startAt: Date.now() - day, pin: '147258' }, { token: alex })).status, 422);
  const noPin = await h.call('POST', '/api/transfers/schedule', { quoteId: sq.body.quoteId, frequency: 'monthly', startAt }, { token: alex });
  assert.equal(noPin.status, 401);
  const r = await h.call('POST', '/api/transfers/schedule', { quoteId: sq.body.quoteId, frequency: 'monthly', startAt, endAt: startAt + 40 * day, purpose: 'Rent', pin: '147258' }, { token: alex });
  assert.equal(r.status, 200);
  const listed = (await h.call('GET', '/api/schedules', null, { token: alex })).body.find(s => s.id === r.body.id);
  assert.equal(listed.kind, 'transfer');
  assert.equal(listed.transfer.rail, 'lux');
  assert.equal(listed.amountMinor, 25000);
  // the quote is single-use
  assert.equal((await h.call('POST', '/api/transfers/schedule', { quoteId: sq.body.quoteId, frequency: 'once', startAt, pin: '147258' }, { token: alex })).status, 409);

  // due now: the job sends it once and moves to next month
  const due = Date.now() - 1000;
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', due, r.body.id);
  const m0 = await bal(maya);
  Pay.runSchedules(goalDeposit);
  Pay.runSchedules(goalDeposit); // a second tick must not send it again
  assert.equal((await bal(maya)).currentMinor, m0.currentMinor + 25000);
  const s1 = h.db.one('SELECT * FROM scheduled_payments WHERE id = ?', r.body.id);
  assert.ok(s1.last_transaction_id && !s1.last_error);
  assert.equal(s1.status, 'active');
  assert.ok(s1.next_run_at > Date.now());

  // past the end date: completes instead of scheduling another run
  h.db.run("UPDATE scheduled_payments SET next_run_at = ?, payload = json_set(payload, '$.endAt', ?) WHERE id = ?", Date.now() - 1000, Date.now() + 60000, r.body.id);
  h.db.run('UPDATE transactions SET created_at = created_at - 900000');
  Pay.runSchedules(goalDeposit);
  assert.equal(h.db.one('SELECT status FROM scheduled_payments WHERE id = ?', r.body.id).status, 'completed');

  // monthly runs keep the day of the month: Jan 31 -> Feb 28 -> Mar 31
  const jan31 = new Date(2027, 0, 31, 8).getTime();
  const feb = Pay.nextRun(jan31, 'monthly', 31), mar = Pay.nextRun(feb, 'monthly', 31);
  assert.deepEqual([new Date(feb).getMonth(), new Date(feb).getDate(), new Date(mar).getMonth(), new Date(mar).getDate()], [1, 28, 2, 31]);

  // not enough balance on the day: nothing moves, the error is recorded, the schedule continues
  const bq = await quote({ ...body, sourceAccountId: acc[1].id, amount: '95000.00', forSchedule: true });
  assert.equal(bq.status, 200, JSON.stringify(bq.body));
  const big = (await h.call('POST', '/api/transfers/schedule', { quoteId: bq.body.quoteId, frequency: 'weekly', startAt, pin: '147258' }, { token: alex })).body.id;
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() - 1000, big);
  const a0 = await bal(alex, 1);
  assert.equal(a0.type, 'savings');
  assert.ok(a0.availableMinor < 9_500_000, 'test needs a source balance below the scheduled amount');
  Pay.runSchedules(goalDeposit);
  const sb = h.db.one('SELECT * FROM scheduled_payments WHERE id = ?', big);
  assert.ok(sb.last_error && !sb.last_transaction_id);
  assert.equal(sb.status, 'active');
  assert.ok(sb.next_run_at > Date.now());
  assert.equal((await bal(alex, 1)).currentMinor, a0.currentMinor);
  assert.ok(h.db.one("SELECT id FROM notifications WHERE user_id = (SELECT user_id FROM scheduled_payments WHERE id = ?) AND title = 'Scheduled transfer failed'", big));
  // pausing then resuming long after skips the missed dates instead of sending them
  await h.call('POST', `/api/schedules/${big}/pause`, {}, { token: alex });
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() - 30 * day, big);
  assert.equal((await h.call('POST', `/api/schedules/${big}/resume`, {}, { token: alex })).status, 200);
  assert.ok(h.db.one('SELECT next_run_at FROM scheduled_payments WHERE id = ?', big).next_run_at > Date.now());
  await h.call('POST', `/api/schedules/${big}/cancel`, {}, { token: alex });
  assert.equal((await trial()).balanced, true);
});

test('time deposits: lock, pay interest minus tax at maturity, forfeit interest when broken early', async () => {
  const TD = await import('../server/engines/deposits.js');
  const td = (body, idemKey = key()) => h.call('POST', '/api/deposits', { pin: '147258', ...body }, { token: alex, idem: idemKey });
  const p = (await h.call('GET', '/api/deposits', null, { token: alex })).body.products;
  assert.ok(p.terms.find(t => t.months === 12).rateBps > p.savingsRateBps);
  assert.equal((await td({ sourceAccountId: acc[0].id, amount: '100.00', months: 6 })).status, 422, 'below minimum');
  assert.equal((await td({ sourceAccountId: acc[0].id, amount: '10000.00', months: 7 })).status, 422, 'unknown term');
  assert.equal((await h.call('POST', '/api/deposits', { sourceAccountId: acc[0].id, amount: '10000.00', months: 6 }, { token: alex, idem: key() })).status, 401, 'PIN required');

  const a0 = await bal(alex);
  const k = key();
  const r = await td({ sourceAccountId: acc[0].id, amount: '10000.00', months: 6 }, k);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await td({ sourceAccountId: acc[0].id, amount: '10000.00', months: 6 }, k)).body.id, r.body.id, 'idempotent');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 1_000_000);
  const dep = r.body;
  assert.equal(dep.status, 'active');
  // locked: no money out, no top-ups
  const out = await quote({ rail: 'own', sourceAccountId: dep.accountId, destAccountId: acc[0].id, amount: '10.00' });
  assert.equal(out.status, 423);
  const topUp = await quote({ rail: 'own', sourceAccountId: acc[0].id, destAccountId: dep.accountId, amount: '10.00' });
  assert.equal(topUp.status, 423);

  // maturity: interest actual/365, 20% tax, everything back to the payout account
  const opened = Date.now() - 200 * 864e5, matures = Date.now() - 1000;
  h.db.run('UPDATE time_deposits SET opened_at = ?, matures_at = ? WHERE id = ?', opened, matures, dep.id);
  const exp = TD.interestFor(1_000_000, dep.rateBps, opened, matures);
  assert.ok(exp.grossMinor > 0 && exp.taxMinor === Math.floor(exp.grossMinor * 0.2));
  const b1 = await bal(alex);
  TD.processMaturities(); TD.processMaturities();
  const done = (await h.call('GET', '/api/deposits/' + dep.id, null, { token: alex })).body;
  assert.equal(done.status, 'matured');
  assert.deepEqual(done.paid, { grossMinor: exp.grossMinor, taxMinor: exp.taxMinor, netMinor: exp.netMinor });
  assert.equal((await bal(alex)).currentMinor, b1.currentMinor + 1_000_000 + exp.netMinor);
  assert.equal(h.db.one('SELECT status FROM bank_accounts WHERE id = ?', dep.accountId).status, 'closed');

  // broken early: principal back, no interest
  const e = (await td({ sourceAccountId: acc[0].id, amount: '5000.00', months: 12 })).body;
  const b2 = await bal(alex);
  const br = await h.call('POST', '/api/deposits/' + e.id + '/break', { pin: '147258' }, { token: alex });
  assert.equal(br.body.status, 'broken');
  assert.equal((await bal(alex)).currentMinor, b2.currentMinor + 500_000);
  assert.equal((await h.call('POST', '/api/deposits/' + e.id + '/break', { pin: '147258' }, { token: alex })).status, 422);
  // another customer cannot see it
  assert.equal((await h.call('GET', '/api/deposits/' + e.id, null, { token: maya })).status, 403);
  assert.equal((await trial()).balanced, true);
});

test('mobile load: network detection, purchase, failed top-up is reversed', async () => {
  const cat = (await h.call('GET', '/api/load/catalog?mobile=09171234567', null, { token: alex })).body;
  assert.equal(cat.detected, 'globe');
  assert.ok(cat.products.some(p => p.kind === 'regular') && cat.products.some(p => p.kind === 'data'));
  const buy = (body, k = key()) => h.call('POST', '/api/load', { accountId: acc[0].id, pin: '147258', ...body }, { token: alex, idem: k });
  assert.equal((await buy({ mobile: '12345', network: 'globe', productCode: 'reg_50' })).status, 422);
  assert.equal((await buy({ mobile: '09171234567', network: 'globe', productCode: 'nope' })).status, 422);
  const a0 = await bal(alex);
  const ok = await buy({ mobile: '09181112222', network: 'smart', productCode: 'smart_data_7d' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'completed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 9900);
  // the sandbox network rejects numbers ending in 0000: money comes back
  const bad = await buy({ mobile: '09181110000', network: 'smart', productCode: 'reg_100' });
  assert.equal(bad.body.error.code, 'load_failed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 9900);
  const recent = (await h.call('GET', '/api/load/recent', null, { token: alex })).body;
  assert.equal(recent.recent[0].mobile, '09181112222');
  assert.equal((await trial()).balanced, true);
});

test('request money and split a bill: pay, decline, cancel, expiry, permissions', async () => {
  const Req = await import('../server/engines/requests.js');
  const req = (path, body = {}, token = alex, idemKey) => h.call('POST', path, body, { token, idem: idemKey });
  assert.equal((await req('/api/requests', { who: '09171234567', amount: '10.00' })).body.error.code, 'own_account');
  assert.equal((await req('/api/requests', { who: '09170000001', amount: '10.00' })).body.error.code, 'recipient_not_found');
  assert.equal((await req('/api/requests/check', { who: '09179876543' })).body.name, 'Maya S.');
  const r1 = (await req('/api/requests', { who: '09179876543', amount: '120.50', note: 'Movie' })).body;
  assert.equal(r1.status, 'open');
  const mine = (await h.call('GET', '/api/requests', null, { token: maya })).body;
  assert.equal(mine.incoming.find(r => r.id === r1.id).person, 'Linus A.');
  // only the payer can pay; then money moves from Maya to the requester
  assert.equal((await req('/api/requests/' + r1.id + '/pay', { accountId: acc[0].id, pin: '147258' }, alex, key())).status, 403);
  const a0 = await bal(alex), m0 = await bal(maya);
  const paid = await req('/api/requests/' + r1.id + '/pay', { accountId: mayaAcc[0].id, pin: '258369' }, maya, key());
  assert.equal(paid.body.status, 'completed', JSON.stringify(paid.body));
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor + 12050);
  assert.equal((await bal(maya)).currentMinor, m0.currentMinor - 12050);
  assert.equal((await req('/api/requests/' + r1.id + '/pay', { accountId: mayaAcc[0].id, pin: '258369' }, maya, key())).body.error.code, 'not_open');
  // decline and cancel
  const r2 = (await req('/api/requests', { who: '09179876543', amount: '5.00' })).body;
  assert.equal((await req('/api/requests/' + r2.id + '/decline', {}, maya)).body.status, 'declined');
  const r3 = (await req('/api/requests', { who: '09179876543', amount: '6.00' })).body;
  assert.equal((await req('/api/requests/' + r3.id + '/cancel', {}, maya)).status, 403);
  assert.equal((await req('/api/requests/' + r3.id + '/cancel')).body.status, 'cancelled');
  // split ₱1,000.01 between me and Maya: Maya owes ₱500.00, I keep ₱500.01
  const sp = (await req('/api/requests/split', { title: 'Dinner', amount: '1000.01', people: ['09179876543'], includeMe: true })).body;
  assert.equal(sp.requests[0].amountMinor, 50000);
  assert.equal(sp.ownShareMinor, 50001);
  assert.equal((await req('/api/requests/split', { title: 'Dinner', amount: '100.00', people: ['09179876543', '+639179876543'] })).status, 422, 'duplicate person');
  // expiry
  h.db.run('UPDATE money_requests SET expires_at = ? WHERE id = ?', Date.now() - 1, sp.requests[0].id);
  Req.expireOld();
  assert.equal(h.db.one('SELECT status FROM money_requests WHERE id = ?', sp.requests[0].id).status, 'expired');
  assert.equal((await trial()).balanced, true);
});

test('rewards: welcome bonus, earn on new spending only, clawback on reversal, cashback through the ledger', async () => {
  const Rw = await import('../server/engines/rewards.js');
  const Tx = await import('../server/engines/transactions.js');
  const r0 = (await h.call('GET', '/api/rewards', null, { token: maya })).body;
  assert.equal(r0.points, 100, 'welcome bonus only; past spending does not count');
  // a ₱250 QR-style purchase earns 2 points
  const cards = (await h.call('GET', '/api/cards', null, { token: maya })).body;
  const card = cards.find(c => c.status === 'active') || cards[0];
  assert.equal(card.status, 'active', 'Maya has an active card');
  const buy = await h.call('POST', '/api/sandbox/card-purchase', { cardId: card.id, amount: '250.00', merchant: 'Shop' }, { token: maya });
  assert.equal(buy.status, 200, JSON.stringify(buy.body));
  const r1 = (await h.call('GET', '/api/rewards', null, { token: maya })).body;
  assert.equal(r1.points, 102);
  Rw.sync(); assert.equal((await h.call('GET', '/api/rewards', null, { token: maya })).body.points, 102, 'earning is idempotent');
  // reversing the purchase takes the points back once
  const earned = r1.history.find(e => e.kind === 'earn').sourceTransactionId;
  Tx.reverseTransaction(earned, 'test');
  Rw.sync(); Rw.sync();
  assert.equal((await h.call('GET', '/api/rewards', null, { token: maya })).body.points, 100);
  // redeem
  assert.equal((await h.call('POST', '/api/rewards/redeem', { points: 50 }, { token: maya, idem: key() })).status, 422, 'below minimum');
  assert.equal((await h.call('POST', '/api/rewards/redeem', { points: 500 }, { token: maya, idem: key() })).body.error.code, 'not_enough_points');
  const m0 = await bal(maya);
  const k = key();
  const red = await h.call('POST', '/api/rewards/redeem', { points: 100, accountId: mayaAcc[0].id }, { token: maya, idem: k });
  assert.equal(red.body.cashbackMinor, 1000);
  assert.equal((await h.call('POST', '/api/rewards/redeem', { points: 100, accountId: mayaAcc[0].id }, { token: maya, idem: k })).body.replayed, true);
  assert.equal((await bal(maya)).currentMinor, m0.currentMinor + 1000);
  assert.equal((await h.call('GET', '/api/rewards', null, { token: maya })).body.points, 0);
  assert.equal((await trial()).balanced, true);
});

test('daily reconciliation finds no mismatches', async () => {
  const { reconcile } = await import('../server/engines/reports.js');
  const r = reconcile('test');
  assert.deepEqual(r.mismatches, []);
  assert.equal(r.balanced, 1);
});

// ----- batch: server-side money correctness (C4–C8, C11, C12, H10–H13, H20, M15, M21, M23–M25, M28, L33–L35)
const DAY = 864e5;
const ALEX = '+639171234567', MAYA = '+639179876543';
const userRow = mobile => h.db.one('SELECT * FROM users WHERE mobile = ?', mobile);
const accRow = accountId => h.db.one('SELECT * FROM bank_accounts WHERE id = ?', accountId);
const titlesSince = (mobile, since) => h.db.all('SELECT title FROM notifications WHERE user_id = ? AND created_at >= ? ORDER BY created_at', userRow(mobile).id, since).map(n => n.title);
const staff = async () => ({
  mk: (await h.call('POST', '/admin/api/login', { email: 'maker@bank.test', password: 'AdminSandbox123' })).body.token,
  ck: (await h.call('POST', '/admin/api/login', { email: 'checker@bank.test', password: 'AdminSandbox123' })).body.token
});
// Recent failed PINs send a payment to manual review (risk rule 7): used to create held payments.
const withHeldPayments = (mobile, fn) => { h.db.run('UPDATE users SET failed_pins = 3 WHERE mobile = ?', mobile); try { return fn(); } finally { h.db.run('UPDATE users SET failed_pins = 0 WHERE mobile = ?', mobile); } };
const coopBiller = async () => (await h.call('GET', '/api/bills/billers?category=electricity', null, { token: alex })).body.find(b => b.feeMinor > 0);

test('C11: a JSON number amount means pesos, exactly like a string', async () => {
  const { amountFrom } = await import('../server/lib/util.js');
  for (const v of [500, '500', '500.00', '₱500', '500.0']) assert.equal(amountFrom({ amount: v }), 50000, String(v));
  assert.equal(amountFrom({ amount: 12.5 }), 1250);
  assert.equal(amountFrom({ amount: 0.01 }), 1);
  assert.equal(amountFrom({ amountMinor: 500 }), 500, 'amountMinor stays integer centavos');
  for (const v of [0.1 + 0.2, 1.005, -5, '-5', NaN, Infinity, 1e21, '12.345', '', null, true, 0])
    assert.throws(() => amountFrom({ amount: v }), e => e.code === 'invalid_amount', String(v));
  // end to end: a number amount on a money endpoint is pesos
  const r = await h.call('POST', '/api/deposits/estimate', { amount: 10000, months: 3 }, { token: alex });
  assert.equal(r.body.principalMinor, 1_000_000);
});

test('C4, L35: mobile load is delivered only after the payment completed; one message per load; catalog says when to pick the network', async () => {
  const Load = await import('../server/engines/load.js');
  const Tx = await import('../server/engines/transactions.js');
  const buy = (mobile, productCode) => Load.buy({ user: userRow(ALEX), session: null, accountId: acc[0].id, mobile, network: 'smart', productCode, idempotencyKey: key() });
  const delivered = txId => h.db.one('SELECT provider_ref FROM load_purchases WHERE transaction_id = ?', txId).provider_ref;
  const a0 = await bal(alex);
  const [held, rejected, heldBad] = withHeldPayments(ALEX, () => [buy('09181113333', 'reg_50'), buy('09181114444', 'reg_20'), buy('09181110000', 'reg_30')]);
  for (const t of [held, rejected, heldBad]) { assert.equal(t.status, 'pending'); assert.equal(delivered(t.id), null, 'no top-up while the payment is held'); }
  assert.equal(Load.deliverApproved(), 0);
  Tx.rejectReview(rejected.id, 'adm_test');
  const t0 = Date.now();
  Tx.approveReview(held.id, 'adm_test'); Tx.approveReview(heldBad.id, 'adm_test');
  assert.equal(Load.deliverApproved(), 2);
  assert.equal(Load.deliverApproved(), 0, 'each load is delivered once');
  assert.ok(delivered(held.id), 'approved payment: load delivered');
  assert.equal(delivered(rejected.id), null, 'rejected payment: never delivered');
  assert.equal(h.db.one('SELECT status FROM transactions WHERE id = ?', heldBad.id).status, 'reversed', 'network refused: payment reversed');
  assert.deepEqual(titlesSince(ALEX, t0).sort(), ['Load not sent', 'Load sent']);
  const a1 = await bal(alex);
  assert.equal(a1.currentMinor, a0.currentMinor - 5000);
  assert.equal(a1.availableMinor, a0.availableMinor - 5000, 'no holds left behind');
  // completed payment, network refuses: exactly one message
  const t1 = Date.now();
  const bad = await h.call('POST', '/api/load', { accountId: acc[0].id, mobile: '09181120000', network: 'smart', productCode: 'reg_15', pin: '147258' }, { token: alex, idem: key() });
  assert.equal(bad.body.error.code, 'load_failed');
  assert.deepEqual(titlesSince(ALEX, t1), ['Load not sent']);
  // catalog
  const known = (await h.call('GET', '/api/load/catalog?mobile=09181234567', null, { token: alex })).body;
  assert.equal(known.detected, 'smart'); assert.match(known.hint, /TM, TNT/);
  const unknown = (await h.call('GET', '/api/load/catalog?mobile=09221234567', null, { token: alex })).body;
  assert.equal(unknown.detected, null); assert.match(unknown.hint, /Pick/);
  assert.ok(known.products.some(p => p.name === '₱1,000 load'));
  assert.equal((await trial()).balanced, true);
});

test('C5, C6, L33: staff holds are respected, a running deposit cannot be unlocked or reversed, interest only on what is left, real payout account shown', async () => {
  const TD = await import('../server/engines/deposits.js');
  const Acc = await import('../server/engines/accounts.js');
  const Tx = await import('../server/engines/transactions.js');
  const { mk, ck } = await staff();
  const ask = (action, payload) => h.call('POST', '/admin/api/approvals', { action, reason: 'Batch test', payload }, { token: mk });
  const approve = async (action, payload) => { const a = await ask(action, payload); assert.equal(a.status, 200, JSON.stringify(a.body)); return h.call('POST', `/admin/api/approvals/${a.body.id}/decide`, { decision: 'approve' }, { token: ck }); };
  const extra = Acc.openAccount(userRow(ALEX).id, 'savings', 'Payout test');
  const r = await h.call('POST', '/api/deposits', { sourceAccountId: acc[0].id, payoutAccountId: extra.id, amount: 10000, months: 3, pin: '147258' }, { token: alex, idem: key() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const dep = r.body;
  assert.equal(dep.principalMinor, 1_000_000);

  // C6: the back office cannot make it active, close it, or reverse its placement
  for (const status of ['active', 'closed']) assert.equal((await ask('restrict_account', { accountId: dep.accountId, status })).body.error.code, 'time_deposit_running', status);
  assert.equal((await ask('reverse_transaction', { transactionId: dep.placementTransactionId })).body.error.code, 'time_deposit_transaction');
  assert.equal((await ask('refund_transaction', { transactionId: dep.placementTransactionId, amount: '1.00' })).body.error.code, 'time_deposit_transaction');
  assert.throws(() => Tx.reverseTransaction(dep.placementTransactionId, 'x'), e => e.code === 'time_deposit_transaction');

  // C5: a staff freeze is never lifted by the deposit
  assert.equal((await approve('restrict_account', { accountId: dep.accountId, status: 'frozen' })).body.status, 'approved');
  const br = await h.call('POST', '/api/deposits/' + dep.id + '/break', { pin: '147258' }, { token: alex });
  assert.equal(br.status, 423); assert.equal(br.body.error.code, 'account_on_hold');
  h.db.run('UPDATE time_deposits SET opened_at = ?, matures_at = ? WHERE id = ?', Date.now() - 92 * DAY, Date.now() - 1000, dep.id);
  assert.equal(TD.processMaturities(), 0, 'maturity waits while frozen');
  assert.equal(accRow(dep.accountId).status, 'frozen');
  assert.equal(h.db.one('SELECT status FROM time_deposits WHERE id = ?', dep.id).status, 'active');
  // lifting the hold puts the deposit lock back (restricted), never 'active'
  assert.equal((await approve('restrict_account', { accountId: dep.accountId, status: 'restricted' })).body.status, 'approved');
  assert.equal(accRow(dep.accountId).restriction_reason, TD.LOCK_REASON);

  // C6: money that left while the account was wrongly active earns no interest
  Acc.setStatus(dep.accountId, 'active', null); // the old back-office path
  const out = await quote({ rail: 'own', sourceAccountId: dep.accountId, destAccountId: acc[0].id, amount: '4000.00' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal((await send(out.body.quoteId, key())).body.status, 'completed');
  Acc.setStatus(dep.accountId, 'restricted', TD.LOCK_REASON);
  // L33: the chosen payout account closed in the meantime: money goes to Main and the deposit says so
  h.db.run("UPDATE bank_accounts SET status = 'closed' WHERE id = ?", extra.id);
  const td = h.db.one('SELECT * FROM time_deposits WHERE id = ?', dep.id);
  const exp = TD.interestFor(600_000, td.rate_bps, td.opened_at, td.matures_at);
  const b0 = await bal(alex);
  assert.equal(TD.processMaturities(), 1);
  const done = (await h.call('GET', '/api/deposits/' + dep.id, null, { token: alex })).body;
  assert.equal(done.status, 'matured');
  assert.equal(done.paid.grossMinor, exp.grossMinor, 'interest on the ₱6,000 left, not the ₱10,000 principal');
  assert.equal((await bal(alex)).currentMinor, b0.currentMinor + 600_000 + exp.netMinor);
  assert.equal(done.payoutAccount.id, acc[0].id);
  assert.equal((await trial()).balanced, true);
});

test('C7, H11, M15: schedules never burst after downtime, skip stale dates, stop for inactive customers; bills keep their day', async () => {
  const Pay = await import('../server/engines/payments.js');
  const { goalDeposit } = await import('../server/engines/savings.js');
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'Burst test', target: 5000 }, { token: alex })).body;
  assert.equal(goal.targetMinor, 500_000);
  const saved = async () => (await h.call('GET', `/api/savings/goals/${goal.id}`, null, { token: alex })).body.savedMinor;
  const sid = Pay.schedule(userRow(ALEX).id, { kind: 'goal_deposit', payload: { goalId: goal.id }, amountMinor: 10_000, frequency: 'weekly', startAt: Date.now() + DAY });
  const row = () => h.db.one('SELECT * FROM scheduled_payments WHERE id = ?', sid);
  // down for three weeks: nothing is sent late, the customer is told once, the next date is ahead
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() - 21 * DAY - 3600e3, sid);
  const t0 = Date.now();
  Pay.runSchedules(goalDeposit); Pay.runSchedules(goalDeposit);
  assert.equal(await saved(), 0);
  assert.ok(row().next_run_at > Date.now() && row().next_run_at <= Date.now() + 7 * DAY);
  assert.match(row().last_error, /Missed/);
  assert.equal(row().status, 'active');
  assert.deepEqual(titlesSince(ALEX, t0), ['Scheduled payment missed']);
  // a short outage (due a few hours ago): sent once, then the next date is ahead
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() - 3 * 3600e3, sid);
  Pay.runSchedules(goalDeposit); Pay.runSchedules(goalDeposit); Pay.runSchedules(goalDeposit);
  assert.equal(await saved(), 10_000);
  assert.ok(row().next_run_at > Date.now());
  // H11: a locked customer's schedules move no money
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() - 1000, sid);
  h.db.run("UPDATE users SET status = 'locked' WHERE mobile = ?", ALEX);
  try { Pay.runSchedules(goalDeposit); } finally { h.db.run("UPDATE users SET status = 'active' WHERE mobile = ?", ALEX); }
  assert.equal(await saved(), 10_000);
  assert.match(row().last_error, /not active/);
  assert.equal(row().last_transaction_id, null);
  await h.call('POST', `/api/schedules/${sid}/cancel`, {}, { token: alex });
  // M15: a bill scheduled on the 31st keeps the 31st (Feb 28 -> Mar 31)
  const d = new Date(); d.setHours(9, 0, 0, 0); d.setDate(1);
  do d.setMonth(d.getMonth() + 1); while (new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() !== 31);
  d.setDate(31);
  const coop = await coopBiller();
  const s = await h.call('POST', '/api/schedules', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '100.00', frequency: 'monthly', startAt: d.getTime(), pin: '147258' }, { token: alex });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const p = JSON.parse(h.db.one('SELECT payload FROM scheduled_payments WHERE id = ?', s.body.id).payload);
  assert.equal(p.anchorDay, 31);
  const feb = new Date(2027, 1, 28, 9).getTime();
  assert.equal(new Date(Pay.nextRun(feb, 'monthly', p.anchorDay)).getDate(), 31);
  await h.call('POST', `/api/schedules/${s.body.id}/cancel`, {}, { token: alex });
  assert.equal((await trial()).balanced, true);
});

test('C8: a QR payment request is paid once, for its own amount, into its own account', async () => {
  const QR = await import('../server/lib/qrph.js');
  const rq = (await h.call('POST', '/api/qr/request', { amount: 150, note: 'Lunch' }, { token: alex })).body;
  assert.equal(rq.amountMinor, 15_000, 'number amount = pesos');
  const resolve = payload => h.call('POST', '/api/qr/resolve', { payload }, { token: maya });
  const info = (await resolve(rq.payload)).body;
  assert.equal(info.requestId, rq.requestId);
  assert.equal(info.amountMinor, 15_000); assert.equal(info.fixedAmount, true);
  const pay = (payload, amount) => h.call('POST', '/api/qr/pay', { accountId: mayaAcc[0].id, payload, amount, pin: '258369' }, { token: maya, idem: key() });
  assert.equal((await pay(rq.payload, '1.50')).body.error.code, 'amount_fixed');
  const a0 = await bal(alex);
  const p1 = await pay(rq.payload, '150.00');
  assert.equal(p1.body.status, 'completed', JSON.stringify(p1.body));
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor + 15_000);
  const listed = (await h.call('GET', '/api/qr/requests', null, { token: alex })).body;
  assert.equal(listed.find(r => r.id === rq.requestId).status, 'paid');
  assert.equal((await pay(rq.payload, '150.00')).body.error.code, 'request_closed', 'cannot be paid twice');
  assert.equal((await resolve(rq.payload)).body.error.code, 'request_closed');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor + 15_000);
  // a QR that reuses a request's reference with another account is refused
  const rq2 = (await h.call('POST', '/api/qr/request', { amount: '20.00' }, { token: alex })).body;
  const forged = QR.encode({ kind: 'p2p', accountRef: acc[1].number, name: 'Linus A.', amountMinor: 2000, reference: rq2.requestId });
  assert.equal((await resolve(forged)).body.error.code, 'invalid_qr');
  // expired requests are refused
  h.db.run('UPDATE payment_requests SET created_at = ? WHERE id = ?', Date.now() - 8 * DAY, rq2.requestId);
  const ex = await resolve(rq2.payload);
  assert.equal(ex.body.error.code, 'request_closed'); assert.match(ex.body.error.message, /expired/);
  // requests made before the fix (12-character reference) are matched by their exact QR text
  const legacyId = 'pr_' + 'ab'.repeat(10);
  const legacy = QR.encode({ kind: 'p2p', accountRef: acc[0].number, name: 'Linus A.', city: 'Manila', amountMinor: 2500, reference: legacyId.slice(3, 15) });
  h.db.run("INSERT INTO payment_requests (id, user_id, account_id, amount_minor, note, qr_payload, status, paid_transaction_id, created_at) VALUES (?,?,?,?,?,?,'open',NULL,?)", legacyId, userRow(ALEX).id, acc[0].id, 2500, null, legacy, Date.now());
  assert.equal((await pay(legacy, '25.00')).body.status, 'completed');
  assert.equal(h.db.one('SELECT status FROM payment_requests WHERE id = ?', legacyId).status, 'paid');
  assert.equal((await pay(legacy, '25.00')).body.error.code, 'request_closed');
  assert.equal((await trial()).balanced, true);
});

test('C12: a transfer returned by the receiving bank after acceptance releases the hold and tells the customer', async () => {
  const Tx = await import('../server/engines/transactions.js');
  const a0 = await bal(alex);
  const q = await quote({ rail: 'instapay', sourceAccountId: acc[0].id, bankCode: 'BDO', accountNumber: '5501928374', amount: '30.31' });
  const t = (await send(q.body.quoteId, key())).body;
  assert.equal(t.status, 'processing');
  assert.equal((await bal(alex)).heldMinor, a0.heldMinor + 3031 + 1500);
  Tx.settlePending();
  assert.equal(h.db.one('SELECT status FROM transactions WHERE id = ?', t.id).status, 'processing', 'not before the settlement time');
  h.db.run('UPDATE external_settlements SET settle_after = 1 WHERE transaction_id = ?', t.id);
  const t0 = Date.now();
  Tx.settlePending(); Tx.settlePending();
  const d = (await h.call('GET', '/api/transactions/' + t.id, null, { token: alex })).body;
  assert.equal(d.status, 'failed'); assert.match(d.failureReason, /returned/);
  const a1 = await bal(alex);
  assert.equal(a1.currentMinor, a0.currentMinor); assert.equal(a1.availableMinor, a0.availableMinor); assert.equal(a1.heldMinor, a0.heldMinor);
  assert.deepEqual(titlesSince(ALEX, t0), ['Payment failed']);
  assert.equal(h.db.one('SELECT status FROM external_settlements WHERE transaction_id = ?', t.id).status, 'failed');
  assert.equal((await trial()).balanced, true);
});

test('H10: a daily job is marked done only after it succeeds, retried at most every few minutes; interest accrual finishes the rest', async () => {
  const J = await import('../server/jobs.js');
  const S = await import('../server/engines/savings.js');
  let calls = 0;
  const at = new Date(2099, 2, 1, 10).getTime();
  assert.throws(() => J.onceDaily('h10test', () => { calls++; throw new Error('boom'); }, at), /boom/);
  assert.equal(J.onceDaily('h10test', () => calls++, at + 60e3), false, 'no retry storm');
  assert.equal(calls, 1);
  assert.equal(J.onceDaily('h10test', () => calls++, at + J.DAILY_RETRY_MS), true, 'retried after a failure');
  assert.equal(J.onceDaily('h10test', () => calls++, at + 3 * J.DAILY_RETRY_MS), false, 'done for the day');
  assert.equal(calls, 2);
  // one account that can't be credited does not stop the others; the retry finishes it
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'Accrual test', target: '5000' }, { token: alex })).body;
  const dep = await h.call('POST', `/api/savings/goals/${goal.id}/deposit`, { amount: '1000.00' }, { token: alex, idem: key() });
  assert.equal(dep.body.status, 'completed', JSON.stringify(dep.body));
  assert.equal(accRow(goal.accountId).interest_rate_bps > 0 && accRow(goal.accountId).status, 'active');
  h.db.run("INSERT INTO time_deposits (id, user_id, account_id, payout_account_id, principal_minor, term_months, rate_bps, opened_at, matures_at, status) VALUES ('td_h10', ?, ?, ?, 1, 1, 0, ?, ?, 'active')", userRow(ALEX).id, goal.accountId, acc[0].id, Date.now(), Date.now() + DAY);
  const day = '2098-05-05';
  try { assert.throws(() => S.accrueInterest(day), /1 account/); } finally { h.db.run("DELETE FROM time_deposits WHERE id = 'td_h10'"); }
  assert.ok(h.db.one('SELECT COUNT(*) n FROM interest_records WHERE period_date = ?', day).n > 0, 'other accounts accrued');
  assert.equal(h.db.one('SELECT COUNT(*) n FROM interest_records WHERE period_date = ? AND account_id = ?', day, goal.accountId).n, 0);
  assert.equal(S.accrueInterest(day), 1, 'the retry finishes the remaining account');
  assert.equal(S.accrueInterest(day), 0);
  assert.equal((await trial()).balanced, true);
});

test('H12, H13: cash pickup codes come from a CSPRNG; bank cash-out counts against the Cash out limit, not InstaPay', async () => {
  const { readFileSync } = await import('node:fs');
  assert.ok(!readFileSync(new URL('../server/engines/payments.js', import.meta.url), 'utf8').includes('Math.random'));
  const used = async () => Object.fromEntries((await h.call('GET', '/api/limits', null, { token: alex })).body.map(l => [l.channel, l.usedMinor]));
  const u0 = await used();
  const co = await h.call('POST', '/api/cash/out', { method: 'bank', accountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401928374', amount: 150, pin: '147258' }, { token: alex, idem: key() });
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.equal(co.body.amountMinor, 15_000);
  assert.equal(co.body.rail, 'instapay', 'still settles over InstaPay');
  const u1 = await used();
  assert.equal(u1.cash_out - u0.cash_out, 15_000);
  assert.equal(u1.instapay, u0.instapay);
  // the per-transaction limit that applies is the Cash out one
  h.db.run("INSERT INTO transaction_limits (user_id, channel, per_txn_minor, daily_minor) VALUES (?, 'cash_out', 10000, 10000000) ON CONFLICT(user_id, channel) DO UPDATE SET per_txn_minor = 10000", userRow(ALEX).id);
  try {
    const over = await h.call('POST', '/api/cash/out', { method: 'bank', accountId: acc[0].id, bankCode: 'BPI', accountNumber: '4401928375', amount: '150.00', pin: '147258' }, { token: alex, idem: key() });
    assert.equal(over.body.error.code, 'limit_per_txn');
  } finally { h.db.run("DELETE FROM transaction_limits WHERE user_id = ? AND channel = 'cash_out'", userRow(ALEX).id); }
  const otc = await h.call('POST', '/api/cash/out', { method: 'otc', accountId: acc[0].id, amount: '100.00', pin: '147258' }, { token: alex, idem: key() });
  assert.match(otc.body.metadata.claimCode, /^\d{6}-\d{4}$/);
});

test('H20, M21: a request with a held payment never expires and becomes paid; two same-amount requests can both be paid', async () => {
  const Req = await import('../server/engines/requests.js');
  const Tx = await import('../server/engines/transactions.js');
  h.db.run('UPDATE money_requests SET created_at = created_at - ?', 2 * DAY); // outside the 5-a-day anti-spam window
  const r = (await h.call('POST', '/api/requests', { who: '09179876543', amount: 42 }, { token: alex })).body;
  assert.equal(r.amountMinor, 4200);
  const t = withHeldPayments(MAYA, () => Req.pay(userRow(MAYA), r.id, { accountId: mayaAcc[0].id, idempotencyKey: key(), session: null }));
  assert.equal(t.status, 'pending');
  h.db.run('UPDATE money_requests SET expires_at = ? WHERE id = ?', Date.now() - 1, r.id);
  Req.expireOld();
  assert.equal(h.db.one('SELECT status FROM money_requests WHERE id = ?', r.id).status, 'open', 'not expired while its payment is held');
  Tx.approveReview(t.id, 'adm_test');
  const listed = (await h.call('GET', '/api/requests', null, { token: alex })).body.outgoing.find(x => x.id === r.id);
  assert.equal(listed.status, 'paid');
  // M21: each request is its own obligation, even for the same amount within the duplicate window
  const r1 = (await h.call('POST', '/api/requests', { who: '09179876543', amount: '7.00' }, { token: alex })).body;
  const r2 = (await h.call('POST', '/api/requests', { who: '09179876543', amount: '7.00' }, { token: alex })).body;
  for (const x of [r1, r2]) {
    const p = await h.call('POST', `/api/requests/${x.id}/pay`, { accountId: mayaAcc[0].id, pin: '258369' }, { token: maya, idem: key() });
    assert.equal(p.body.status, 'completed', JSON.stringify(p.body));
  }
  assert.equal((await trial()).balanced, true);
});

test('M23: reusing an Idempotency-Key for a different payment is refused, never answered with the old payment', async () => {
  const coop = await coopBiller();
  const k = key();
  const pay = amount => h.call('POST', '/api/bills/pay', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount, pin: '147258' }, { token: alex, idem: k });
  const a0 = await bal(alex);
  const p1 = await pay('101.00');
  assert.equal(p1.body.status, 'completed');
  const p2 = await pay('202.00');
  assert.equal(p2.status, 409); assert.equal(p2.body.error.code, 'idempotency_conflict');
  const p3 = await pay('101.00');
  assert.equal(p3.body.replayed, true); assert.equal(p3.body.id, p1.body.id);
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor - 10_100 - coop.feeMinor, 'paid once');
  // transfers: the same key with a new quote for another amount
  const k2 = key();
  const q1 = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '11.00' });
  assert.equal((await send(q1.body.quoteId, k2)).body.status, 'completed');
  const q2 = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09179876543', amount: '12.00' });
  assert.equal((await send(q2.body.quoteId, k2)).body.error.code, 'idempotency_conflict');
  assert.equal((await send(q1.body.quoteId, k2)).body.replayed, true);
});

test('M24: refunds are atomic, allow several partial refunds up to the original, and validate the amount', async () => {
  const Tx = await import('../server/engines/transactions.js');
  const coop = await coopBiller();
  const t = (await h.call('POST', '/api/bills/pay', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '100.00', pin: '147258' }, { token: alex, idem: key() })).body;
  assert.equal(t.status, 'completed');
  const a0 = await bal(alex);
  for (const v of [0, -5, 1.5, '100']) assert.throws(() => Tx.refundTransaction(t.id, v, 'x'), e => e.code === 'invalid_amount', String(v));
  Tx.refundTransaction(t.id, 3000, 'part');
  const st = () => h.db.one('SELECT status FROM transactions WHERE id = ?', t.id).status;
  assert.equal(st(), 'completed', 'partly refunded stays refundable');
  assert.throws(() => Tx.refundTransaction(t.id, 7001, 'x'), e => e.code === 'refund_too_large');
  assert.throws(() => Tx.reverseTransaction(t.id, 'x'), e => e.code === 'partly_refunded');
  // through the back office (amount in pesos), maker-checker
  const { mk, ck } = await staff();
  const a = await h.call('POST', '/admin/api/approvals', { action: 'refund_transaction', reason: 'Biller refund', payload: { transactionId: t.id, amount: '70.00' } }, { token: mk });
  assert.equal((await h.call('POST', `/admin/api/approvals/${a.body.id}/decide`, { decision: 'approve' }, { token: ck })).body.status, 'approved');
  assert.equal(st(), 'refunded');
  assert.throws(() => Tx.refundTransaction(t.id, 1, 'x'), e => e.code === 'not_refundable');
  assert.equal((await bal(alex)).currentMinor, a0.currentMinor + 10_000);
  assert.equal(h.db.one("SELECT COUNT(*) n FROM transactions WHERE related_transaction_id = ? AND type = 'refund'", t.id).n, 2);
  assert.equal((await trial()).balanced, true);
});

test('M25: approving a held transfer whose recipient account closed meanwhile fails it and returns the hold', async () => {
  const Acc = await import('../server/engines/accounts.js');
  const Tx = await import('../server/engines/transactions.js');
  const temp = Acc.openAccount(userRow(MAYA).id, 'savings', 'Temp');
  const t = withHeldPayments(ALEX, () => Tx.sendMoney({ user: userRow(ALEX), source: accRow(acc[0].id), dest: accRow(temp.id), type: 'transfer_p2p', rail: 'lux', category: 'transfer',
    amountMinor: 2500, counterpartyName: 'Maya S.', counterpartyKey: temp.account_number, idempotencyKey: key() }));
  assert.equal(t.status, 'pending');
  const a0 = await bal(alex);
  h.db.run("UPDATE bank_accounts SET status = 'closed' WHERE id = ?", temp.id);
  const r = Tx.approveReview(t.id, 'adm_test');
  assert.equal(r.status, 'failed'); assert.match(r.failureReason, /can no longer receive/);
  const a1 = await bal(alex);
  assert.equal(a1.availableMinor, a0.availableMinor + 2500); assert.equal(a1.currentMinor, a0.currentMinor);
  const { balance } = await import('../server/engines/ledger.js');
  assert.equal(balance(temp.ledger_account_id), 0);
});

test('M28: a rejected auto-save change keeps the current one; a valid change replaces it', async () => {
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'Auto test', target: '5000' }, { token: alex })).body;
  const auto = body => h.call('POST', `/api/savings/goals/${goal.id}/auto`, { pin: '147258', ...body }, { token: alex }); // M29: turning auto-save on needs the PIN
  assert.equal((await auto({ enabled: true, amount: 200, frequency: 'weekly' })).body.auto.amountMinor, 20_000);
  assert.equal((await auto({ enabled: true, amount: '50.00', frequency: 'weekly' })).status, 422);
  assert.equal((await auto({ enabled: true, amount: '300.00', frequency: 'daily' })).status, 422);
  const g = (await h.call('GET', `/api/savings/goals/${goal.id}`, null, { token: alex })).body;
  assert.equal(g.auto.amountMinor, 20_000, 'still saving after a rejected change');
  assert.equal((await auto({ enabled: true, amount: '300.00', frequency: 'monthly' })).body.auto.amountMinor, 30_000);
  const active = h.db.all("SELECT payload FROM scheduled_payments WHERE kind = 'goal_deposit' AND status = 'active' AND json_extract(payload, '$.goalId') = ?", goal.id);
  assert.equal(active.length, 1, 'the old auto-save was cancelled');
  assert.ok(JSON.parse(active[0].payload).anchorDay >= 1);
  assert.equal((await auto({ enabled: false })).body.auto, null);
});

test('L34: rewards never go negative and customers are enrolled without opening Rewards', async () => {
  const Rw = await import('../server/engines/rewards.js');
  const Tx = await import('../server/engines/transactions.js');
  const uid = userRow(ALEX).id;
  Rw.sync(); Rw.sync();
  assert.equal(h.db.one("SELECT COUNT(*) n FROM reward_entries WHERE user_id = ? AND kind = 'bonus'", uid).n, 1, 'enrolled once, by the job');
  const coop = await coopBiller();
  const t = (await h.call('POST', '/api/bills/pay', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '300.00', pin: '147258' }, { token: alex, idem: key() })).body;
  Rw.sync();
  assert.equal(h.db.one("SELECT points FROM reward_entries WHERE kind = 'earn' AND source_transaction_id = ?", t.id).points, 3);
  // redeem everything, then the purchase is refunded in full: the clawback stops at zero
  const pts = Rw.balanceOf(uid);
  assert.ok(pts >= 100);
  assert.equal((await h.call('POST', '/api/rewards/redeem', { points: pts }, { token: alex, idem: key() })).status, 200);
  assert.equal(Rw.balanceOf(uid), 0);
  Tx.refundTransaction(t.id, 30_000, 'test');
  Rw.sync(); Rw.sync();
  assert.equal(Rw.balanceOf(uid), 0, 'never negative');
  const c = h.db.one("SELECT points, description FROM reward_entries WHERE kind = 'clawback' AND source_transaction_id = ?", t.id);
  assert.equal(c.points, 0); assert.match(c.description, /3 points already redeemed/);
  const { reconcile } = await import('../server/engines/reports.js');
  assert.deepEqual(reconcile('test').mismatches, []);
});

// ----- sign-in, sessions, step-up and security batch ------------------------------------------------
const C2 = '+639175550199';   // customer registered (and approved by a checker) in the C2 test: birth date 1990-04-02, ID ending 0999

test('H6: a customer locked or closed by the bank cannot sign in, unlock, refresh or keep using a session', async () => {
  const dev = 'h6-test-device-000001';
  const uid = userRow(MAYA).id;
  const login = (password = 'Sandbox1234') => h.call('POST', '/api/auth/login', { identifier: '09179876543', password, deviceId: dev, deviceName: 'Test' });
  const t = await h.login('09179876543', 'Sandbox1234', dev);
  const signedIn = (await login()).body;              // trusted device now: tokens straight away
  assert.ok(signedIn.refreshToken);
  h.db.run("UPDATE users SET status = 'locked' WHERE id = ?", uid);
  try {
    const s = await h.call('GET', '/api/dashboard', null, { token: t });
    assert.equal(s.status, 401, 'an existing session stops working'); assert.equal(s.body.error.code, 'session_revoked');
    const l = await login();
    assert.equal(l.status, 403); assert.equal(l.body.error.code, 'account_suspended');
    assert.equal((await login('Wrong-pass-99')).body.error.code, 'invalid_credentials', 'the status is only shown after the right password');
    const u = await h.call('POST', '/api/auth/unlock', { userId: uid, pin: '258369', deviceId: dev, deviceName: 'Test' });
    assert.equal(u.status, 403); assert.equal(u.body.error.code, 'account_suspended');
    assert.equal(userRow(MAYA).failed_pins, 0, 'no PIN guess is even checked');
    const r = await h.call('POST', '/api/auth/refresh', { refreshToken: signedIn.refreshToken });
    assert.equal(r.status, 401); assert.equal(r.body.error.code, 'session_revoked');
    h.db.run("UPDATE users SET status = 'closed' WHERE id = ?", uid);
    assert.equal((await login()).body.error.code, 'account_closed');
  } finally { h.db.run("UPDATE users SET status = 'active', failed_logins = 0, locked_until = NULL WHERE id = ?", uid); }
  assert.equal((await login()).status, 200, 'unlocked by the bank: signing in works again');
  assert.equal((await h.call('GET', '/api/dashboard', null, { token: maya })).status, 200);
});

test('H7: a well-formed device id is required; PIN unlock only works on a remembered trusted device, with an attempt limit', async () => {
  const Auth = await import('../server/engines/auth.js');
  const uid = userRow(ALEX).id;
  for (const deviceId of [undefined, '', 'x', 'short-id', 'has spaces in it, too', 'a'.repeat(81)]) {
    const r = await h.call('POST', '/api/auth/login', { identifier: '09171234567', password: 'Sandbox1234', deviceId });
    assert.equal(r.status, 422, String(deviceId)); assert.equal(r.body.error.code, 'device_required');
  }
  assert.equal((await h.call('POST', '/api/auth/register', { mobile: '09175550188', email: 'h7.test@example.test', password: 'Sandbox1234', acceptTerms: true, deviceId: '' })).body.error.code, 'device_required');
  assert.equal(h.db.one("SELECT COUNT(*) n FROM users WHERE email = 'h7.test@example.test'").n, 0);
  assert.equal(h.db.one("SELECT COUNT(*) n FROM trusted_devices WHERE device_id = '' OR device_id IS NULL").n, 0, 'no empty trusted device');

  const unlock = (deviceId, pin = '147258') => h.call('POST', '/api/auth/unlock', { userId: uid, pin, deviceId, deviceName: 'Test' });
  // the attack: user id + any device string + PIN used to mint a 7-day session
  const forged = await unlock('attacker-device-0001');
  assert.equal(forged.status, 401); assert.equal(forged.body.error.code, 'device_not_trusted');
  // a device that signed in recently unlocks with the PIN, also after signing out (lock screen)
  const dev = 'h7-remembered-device-01';
  const t = await h.login('09171234567', 'Sandbox1234', dev);
  assert.equal((await h.call('POST', '/api/auth/logout', {}, { token: t })).status, 200);
  const ok = await unlock(dev);
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.ok(ok.body.accessToken);
  // its session was ended for a security reason (e.g. a password reset): the password is needed again
  h.db.run("UPDATE sessions SET revoked_at = ?, revoke_reason = 'password_reset' WHERE user_id = ? AND device_id = ?", Date.now(), uid, dev);
  assert.equal((await unlock(dev)).body.error.code, 'device_not_trusted');
  // trusted once, but not signed in for more than 7 days
  const old = 'h7-old-device-00000002';
  await h.login('09171234567', 'Sandbox1234', old);
  h.db.run('UPDATE sessions SET refresh_expires_at = ? WHERE user_id = ? AND device_id = ?', Date.now() - 1000, uid, old);
  assert.equal((await unlock(old)).body.error.code, 'device_not_trusted');
  // per-user limit on unlock attempts (guessing device ids never reaches the PIN check)
  for (let i = Auth.recentFailures('unlock', uid, 15 * 60e3); i < 10; i++) assert.equal((await unlock('attacker-device-' + String(i).padStart(4, '0'))).status, 401);
  const paused = await unlock('attacker-device-9999');
  assert.equal(paused.status, 429); assert.equal(paused.body.error.code, 'unlock_paused');
  assert.equal(userRow(ALEX).failed_pins, 0);
  Auth.clearFailures('unlock', uid);
});

test('H2: switching card controls on or raising the daily limit needs the PIN; switching off or lowering does not', async () => {
  const v = (await h.call('GET', '/api/cards', null, { token: alex })).body.find(c => c.kind === 'virtual' && c.status === 'active');
  const ctl = body => h.call('PATCH', `/api/cards/${v.id}/controls`, body, { token: alex });
  assert.equal(v.controls.international, false);
  const r = await ctl({ international: true });
  assert.equal(r.status, 401); assert.equal(r.body.error.code, 'authorization_required');
  assert.equal((await ctl({ international: true, online: false })).status, 401, 'one loosening change is enough to need the PIN');
  assert.equal((await ctl({ international: true, pin: '147258' })).body.controls.international, true);
  assert.equal((await ctl({ international: false })).body.controls.international, false, 'turning off is one tap');
  assert.equal((await ctl({ online: true })).status, 200, 'already on: nothing widens');
  const limit = v.controls.dailyLimitMinor;
  assert.equal((await ctl({ dailyLimitMinor: limit - 100_000 })).body.controls.dailyLimitMinor, limit - 100_000, 'lowering needs no PIN');
  assert.equal((await ctl({ dailyLimitMinor: 10_000_000 })).body.error.code, 'authorization_required');
  assert.equal((await ctl({ dailyLimitMinor: limit, pin: '147258' })).body.controls.dailyLimitMinor, limit);
  assert.equal((await ctl({ dailyLimitMinor: 99_000_000, pin: '147258' })).status, 422, 'out of range is still refused');
});

test('H3: activating a physical card needs its full number and the banking PIN; its details stay hidden until then', async () => {
  const Cards = await import('../server/engines/cards.js');
  const Auth = await import('../server/engines/auth.js');
  const { decrypt } = await import('../server/lib/util.js');
  const card = Cards.createCard(userRow(ALEX).id, acc[0].id, 'physical', 'Linus Aurin'); // ordered, on its way
  const pan = decrypt(h.db.one('SELECT pan_enc FROM cards WHERE id = ?', card.id).pan_enc);
  const act = body => h.call('POST', `/api/cards/${card.id}/activate`, body, { token: alex });
  try {
    assert.equal((await h.call('POST', `/api/cards/${card.id}/reveal`, { pin: '147258' }, { token: alex })).body.error.code, 'not_activated', 'the number cannot be read in the app first');
    assert.equal((await act({ cardNumber: pan, cardPin: '582914' })).body.error.code, 'authorization_required', 'banking PIN required');
    assert.equal((await act({ last4: card.pan_last4, cardPin: '582914', pin: '147258' })).body.error.code, 'card_number_mismatch', 'the last 4 shown in the app are not enough');
    assert.equal((await act({ cardNumber: pan, cardPin: '123456', pin: '147258' })).status, 422, 'weak card PIN');
    for (let i = 0; i < 4; i++) assert.equal((await act({ cardNumber: pan.slice(0, 12) + '0000', cardPin: '582914', pin: '147258' })).body.error.code, 'card_number_mismatch');
    const paused = await act({ cardNumber: pan, cardPin: '582914', pin: '147258' });
    assert.equal(paused.status, 429); assert.equal(paused.body.error.code, 'activation_paused');
    Auth.clearFailures('card_activation', card.id);
    const ok = await act({ cardNumber: pan.replace(/(\d{4})(?=\d)/g, '$1 '), cardPin: '582914', pin: '147258' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.status, 'active'); assert.equal(ok.body.hasPin, true);
    assert.equal(h.db.one('SELECT status FROM cards WHERE id = ?', card.id).status, 'active');
  } finally { h.db.run("UPDATE cards SET status = 'blocked', block_reason = 'test' WHERE id = ?", card.id); }
});

test('H4: account recovery needs the right birth date and ID ending, pauses after repeated misses, and keeps the PIN lockout', async () => {
  const Auth = await import('../server/engines/auth.js');
  const u = userRow(C2);
  const rec = body => h.call('POST', '/api/auth/recover', { identifier: '09175550199', birthDate: '1990-04-02', ...body });
  assert.equal((await rec({ idLast4: '' })).body.error.code, 'recovery_mismatch', 'an empty ID ending never matches');
  assert.equal((await rec({})).body.error.code, 'recovery_mismatch');
  assert.equal((await rec({ idLast4: '1234' })).body.error.code, 'recovery_mismatch');
  h.db.run('UPDATE users SET failed_logins = 3, locked_until = ?, failed_pins = 2, pin_locked_until = ? WHERE id = ?', Date.now() + 600e3, Date.now() + 600e3, u.id);
  const otp = (await rec({ idLast4: '0999' })).body;
  assert.ok(otp.challengeId, JSON.stringify(otp));
  assert.equal((await h.call('POST', '/api/auth/recover/verify', { challengeId: otp.challengeId, code: otp.sandboxCode })).status, 200);
  const after = userRow(C2);
  assert.equal(after.locked_until, null); assert.equal(after.failed_logins, 0, 'the password lockout is lifted');
  assert.ok(after.pin_locked_until > Date.now(), 'the PIN lockout is not'); assert.equal(after.failed_pins, 2);
  assert.equal(Auth.recentFailures('recovery', u.id, DAY), 0, 'a successful recovery clears its own counter');
  // 5 misses in 24 h pause recovery; an unknown account gets exactly the same replies
  const replies = [];
  for (const who of ['09175550199', '09170000077']) {
    for (let i = 0; i < 5; i++) assert.equal((await h.call('POST', '/api/auth/recover', { identifier: who, birthDate: '1990-04-02', idLast4: '1111' })).body.error.code, 'recovery_mismatch');
    const p = await h.call('POST', '/api/auth/recover', { identifier: who, birthDate: '1990-04-02', idLast4: '0999' });
    assert.equal(p.status, 429, who); assert.equal(p.body.error.code, 'recovery_paused');
    replies.push(p.body.error.message);
  }
  assert.equal(replies[0], replies[1]);
  h.db.run("DELETE FROM auth_failures WHERE kind = 'recovery'");
  h.db.run('UPDATE users SET failed_pins = 0, pin_locked_until = NULL WHERE id = ?', u.id);
});

test('H5: wrong one-time codes are capped per account across fresh codes (24 h rolling), whatever the IP', async () => {
  const uid = userRow(MAYA).id;
  h.db.run('UPDATE otp_challenges SET created_at = created_at - ? WHERE user_id = ?', 2 * DAY, uid); // start with a clean window
  const age = () => h.db.run('UPDATE otp_challenges SET created_at = created_at - 60000 WHERE user_id = ?', uid); // past the 30-s resend wait, inside 24 h
  const start = () => h.call('POST', '/api/auth/forgot', { identifier: '09179876543' });
  const verify = (c, code) => h.call('POST', '/api/auth/forgot/verify', { challengeId: c.challengeId, code, birthDate: '1990-01-01' });
  const a = (await start()).body; age();
  const b = (await start()).body; age();
  const c = (await start()).body; age();
  for (let i = 0; i < 5; i++) assert.equal((await verify(a, '000000')).body.error.code, 'otp_wrong');
  assert.equal((await verify(a, a.sandboxCode)).body.error.code, 'otp_locked', 'this code is used up');
  for (let i = 0; i < 4; i++) assert.equal((await verify(b, '000000')).body.error.code, 'otp_wrong');
  const tenth = await verify(b, '000000');
  assert.equal(tenth.body.error.attemptsLeft, 0);
  // the cap holds for a code issued earlier (5 guesses left on it), for new codes and for other purposes
  const pausedVerify = await verify(c, c.sandboxCode);
  assert.equal(pausedVerify.status, 429); assert.equal(pausedVerify.body.error.code, 'otp_paused');
  assert.equal((await start()).body.error.code, 'otp_paused');
  const l = await h.call('POST', '/api/auth/login', { identifier: '09179876543', password: 'Sandbox1234', deviceId: 'h5-new-device-000001' });
  assert.equal(l.status, 429); assert.equal(l.body.error.code, 'otp_paused');
  // the window rolls: a day later codes work again
  h.db.run('UPDATE otp_challenges SET created_at = created_at - ? WHERE user_id = ?', 2 * DAY, uid);
  assert.equal((await start()).status, 200);
});

test('M30: forgot password answers unknown accounts exactly like real ones; request lookups only find main accounts', async () => {
  const forgot = identifier => h.call('POST', '/api/auth/forgot', { identifier });
  const known = await forgot('09171234567'), unknown = await forgot('09170001234');
  assert.equal(known.status, 200); assert.equal(unknown.status, 200);
  const shape = b => Object.keys(b).filter(k => k !== 'sandboxCode').sort();
  assert.deepEqual(shape(unknown.body), shape(known.body));
  assert.ok(unknown.body.expiresAt > Date.now());
  assert.match(known.body.destinationMasked, /4567$/); assert.match(unknown.body.destinationMasked, /1234$/);
  h.db.run('UPDATE otp_challenges SET created_at = created_at - 60000 WHERE user_id = ?', userRow(MAYA).id); // past the resend wait from the H5 test
  const byEmail = [await forgot(userRow(MAYA).email), await forgot('nobody.here@example.test')];
  assert.equal(byEmail[0].status, 200, JSON.stringify(byEmail[0].body));
  assert.equal(byEmail[0].body.destinationMasked, byEmail[1].body.destinationMasked, 'an email never reveals the mobile on file');
  // resend cooldown and wrong-code replies are identical
  const again = [await forgot('09171234567'), await forgot('09170001234')];
  assert.deepEqual(again.map(r => [r.status, r.body.error.code]), [[429, 'otp_cooldown'], [429, 'otp_cooldown']]);
  const wrong = await Promise.all([known, unknown].map(r => h.call('POST', '/api/auth/forgot/verify', { challengeId: r.body.challengeId, code: '000000', birthDate: '1990-01-01' })));
  assert.deepEqual(wrong[0].body, wrong[1].body); assert.equal(wrong[0].status, wrong[1].status);
  // sign-in: unknown identifier = wrong password
  const li = await Promise.all(['09170001234', '09171234567'].map(identifier => h.call('POST', '/api/auth/login', { identifier, password: 'Not-the-pass1', deviceId: 'm30-test-device-0001' })));
  assert.deepEqual(li[0].body, li[1].body); assert.equal(li[0].status, 401);
  h.db.run('UPDATE users SET failed_logins = 0 WHERE mobile = ?', ALEX);
  // request lookups: a main account number finds the person, a goal account number does not
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'M30 goal', target: '1000' }, { token: maya })).body;
  const check = who => h.call('POST', '/api/requests/check', { who }, { token: alex });
  assert.equal((await check(accRow(goal.accountId).account_number)).body.error.code, 'recipient_not_found');
  assert.equal((await check(accRow(mayaAcc.find(a => a.type === 'checking').id).account_number)).body.name, 'Maya S.');
  assert.equal((await h.call('POST', '/api/requests', { who: accRow(goal.accountId).account_number, amount: '10.00' }, { token: alex })).body.error.code, 'recipient_not_found');
});

test('M31: a password reset needs the SMS code and the birth date on file', async () => {
  h.db.run('UPDATE otp_challenges SET created_at = created_at - ? WHERE user_id = ?', 2 * DAY, userRow(C2).id);
  const st = (await h.call('POST', '/api/auth/forgot', { identifier: '09175550199' })).body;
  const v = body => h.call('POST', '/api/auth/forgot/verify', { challengeId: st.challengeId, code: st.sandboxCode, ...body });
  const none = await v({});
  assert.equal(none.status, 422); assert.equal(none.body.error.code, 'otp_wrong'); assert.match(none.body.error.message, /code or birth date/);
  assert.equal((await v({ birthDate: '1990-04-03' })).body.error.code, 'otp_wrong', 'right code, wrong birth date: same reply as a wrong code');
  const ok = await v({ birthDate: '1990-04-02' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.ok(ok.body.resetToken);
  assert.equal((await h.call('POST', '/api/auth/reset', { resetToken: ok.body.resetToken, password: 'NewSandbox5678' })).status, 200);
  const li = await h.call('POST', '/api/auth/login', { identifier: '09175550199', password: 'NewSandbox5678', deviceId: 'm31-test-device-0001' });
  assert.equal(li.status, 200); assert.equal(li.body.otpRequired, true, 'and a new device still needs a code');
});

test('H8: a large transfer to a typed-in recipient never paid before is reviewed like a brand-new beneficiary', async () => {
  const Risk = await import('../server/engines/risk.js');
  const Tx = await import('../server/engines/transactions.js');
  const base = { userId: userRow(ALEX).id, amountMinor: 5_000_000, rail: 'lux', allowDuplicate: true };
  const flagged = c => Risk.assess({ ...base, ...c }).reasons.some(x => x.rule === 'new_beneficiary_large_amount');
  const mayaNumber = accRow(mayaAcc.find(a => a.type === 'checking').id).account_number;
  assert.equal(flagged({ typedRecipient: true, counterpartyKey: '1234567890123' }), true, 'typed, never paid');
  assert.equal(flagged({ typedRecipient: true, counterpartyKey: mayaNumber }), false, 'typed, paid before');
  assert.equal(flagged({ typedRecipient: true, counterpartyKey: '1234567890123', amountMinor: 4_999_999 }), false, 'below the review amount');
  assert.equal(flagged({ beneficiaryCreatedAt: Date.now() - 2 * DAY, counterpartyKey: '1234567890123' }), false, 'saved more than 24 h ago');
  assert.equal(flagged({ beneficiaryCreatedAt: Date.now() - 3600e3, counterpartyKey: '1234567890123' }), true, 'saved less than 24 h ago (unchanged)');
  // end to end: ₱50,000 typed to a customer Alex never paid is held for review
  await h.call('POST', '/api/sandbox/incoming', { amount: '60000.00' }, { token: alex });
  const q = await quote({ rail: 'lux', sourceAccountId: acc[0].id, mobile: '09175550199', amount: '50000.00' });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const t = (await send(q.body.quoteId, key())).body;
  assert.equal(t.status, 'pending', JSON.stringify(t));
  assert.ok(h.db.one("SELECT id FROM risk_events WHERE transaction_id = ? AND rule = 'new_beneficiary_large_amount'", t.id));
  Tx.rejectReview(t.id, 'adm_test');
  assert.equal((await trial()).balanced, true);
});

test('M29: pulling from a linked bank, auto-save and saving a recipient need the PIN; linked-bank cash in has a daily limit', async () => {
  const linked = (await h.call('GET', '/api/cash/options', null, { token: alex })).body.linked[0];
  const cashIn = (amount, extra = {}) => h.call('POST', '/api/cash/in', { method: 'linked_bank', accountId: acc[0].id, linkedId: linked.id, amount, ...extra }, { token: alex, idem: key() });
  assert.equal((await cashIn('500.00')).body.error.code, 'authorization_required');
  const ok = await cashIn('500.00', { pin: '147258' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.status, 'completed');
  assert.ok((await h.call('GET', '/api/limits', null, { token: alex })).body.find(l => l.channel === 'cash_in').usedMinor >= 50_000);
  const setLimit = daily => h.call('PUT', '/api/limits/cash_in', { daily, pin: '147258' }, { token: alex });
  assert.equal((await setLimit('1000.00')).status, 200);
  try {
    const over = await cashIn('600.00', { pin: '147258' });
    assert.equal(over.status, 422); assert.equal(over.body.error.code, 'limit_daily'); assert.match(over.body.error.message, /add ₱500\.00/);
    assert.equal((await cashIn('500.00', { pin: '147258' })).status, 200, 'up to the limit');
  } finally { assert.equal((await setLimit('200000.00')).status, 200); }
  assert.equal((await h.call('POST', '/api/cash/in', { method: 'otc', accountId: acc[0].id, amount: '500.00' }, { token: alex, idem: key() })).status, 200, 'an over-the-counter code moves nothing yet: no PIN');
  // saving a recipient
  const add = extra => h.call('POST', '/api/beneficiaries', { rail: 'instapay', bankCode: 'BPI', accountNumber: '4401921357', nickname: 'M29', ...extra }, { token: alex });
  assert.equal((await add()).body.error.code, 'authorization_required');
  assert.equal((await add({ pin: '147258' })).status, 200);
  // auto-save: on needs the PIN (after validation), off does not
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'M29 auto', target: '5000' }, { token: alex })).body;
  const auto = body => h.call('POST', `/api/savings/goals/${goal.id}/auto`, body, { token: alex });
  assert.equal((await auto({ enabled: true, amount: '50.00', frequency: 'weekly' })).body.error.code, 'amount', 'validated before the PIN');
  assert.equal((await auto({ enabled: true, amount: '200.00', frequency: 'weekly' })).body.error.code, 'authorization_required');
  assert.equal((await auto({ enabled: true, amount: '200.00', frequency: 'weekly', pin: '147258' })).body.auto.amountMinor, 20_000);
  assert.equal((await auto({ enabled: false })).body.auto, null, 'turning off needs no PIN');
});

test('L40, H21: biometric signatures are compared safely and single use; expired one-time values are purged; the unused step-up endpoint is gone', async () => {
  const Auth = await import('../server/engines/auth.js');
  const { createHmac } = await import('node:crypto');
  const uid = userRow(ALEX).id, dev = 'l40-bio-device-000001';
  const t = await h.login('09171234567', 'Sandbox1234', dev);
  const en = await h.call('POST', '/api/security/biometric', { enabled: true, pin: '147258' }, { token: t });
  assert.ok(en.body.deviceSecret);
  const challenge = async () => (await h.call('POST', '/api/auth/biometric/challenge', { userId: uid, deviceId: dev })).body.challenge;
  const unlock = (c, signature) => h.call('POST', '/api/auth/biometric/unlock', { userId: uid, deviceId: dev, deviceName: 'Test', challenge: c, signature });
  for (const sig of ['', 'abc', 'f'.repeat(64), null, 12]) {
    const r = await unlock(await challenge(), sig);
    assert.equal(r.status, 401, String(sig)); assert.equal(r.body.error.code, 'biometric_failed');
  }
  const c = await challenge();
  const ok = await unlock(c, createHmac('sha256', en.body.deviceSecret).update(c).digest('hex'));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await unlock(c, createHmac('sha256', en.body.deviceSecret).update(c).digest('hex'))).status, 401, 'a challenge is single use');
  assert.equal((await h.call('POST', '/api/auth/biometric/challenge', { userId: uid, deviceId: '' })).body.error.code, 'device_required');
  Auth.clearFailures('unlock', uid);
  const m = new Map([['old', { exp: Date.now() - 1 }], ['new', { exp: Date.now() + 60e3 }]]);
  Auth.purgeExpired(m);
  assert.deepEqual([...m.keys()], ['new']);
  assert.equal((await h.call('POST', '/api/auth/step-up', { pin: '147258' }, { token: alex })).status, 404, 'removed: authorization is per request');
});

test('H19: QR libraries are self-hosted, pinned and verified; no CDN may run scripts', async () => {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  const csp = (await fetch(h.base + '/')).headers.get('content-security-policy');
  assert.equal(/script-src ([^;]*)/.exec(csp)[1].trim(), "'self'");
  for (const f of ['jsQR.js', 'qrcode.js']) {
    const res = await fetch(h.base + '/vendor/' + f);
    assert.equal(res.status, 200, f);
    const lines = (await res.text()).split('\n');
    const want = /SHA-256 of the upstream file[^:]*: ([0-9a-f]{64})/.exec(lines[1])[1];
    assert.equal(createHash('sha256').update(lines.slice(3).join('\n')).digest('hex'), want, f + ' matches the published file');
  }
  assert.doesNotMatch(readFileSync(new URL('../public/js/screens/qr.js', import.meta.url), 'utf8'), /cdn\.jsdelivr|https?:\/\/[^'"]*\.js/);
});

// ----- customer app screens & navigation batch ----------------------------------------------------

test('M5: after a refresh during the resend cooldown, the code just sent can still be verified without its challenge id', async () => {
  const dev = 'm5-device-' + Date.now();
  const reg = await h.call('POST', '/api/auth/register', { mobile: '09175550177', email: 'm5.test@example.test', password: 'Sandbox1234', acceptTerms: true, deviceId: dev, deviceName: 'Test' });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  const call = (m, p, b) => h.call(m, p, b, { token: reg.body.accessToken });
  // the app lost the challenge id (refresh) and asking again hits the cooldown
  const again = await call('POST', '/api/onboarding/otp/send', { channel: 'sms' });
  assert.equal(again.status, 429); assert.equal(again.body.error.code, 'otp_cooldown'); assert.ok(again.body.error.retryAfterMs > 0);
  assert.equal((await call('POST', '/api/onboarding/otp/verify', { channel: 'email', code: reg.body.otp.sandboxCode })).body.error.code, 'otp_invalid', 'only the channel the code was sent on');
  assert.equal((await call('POST', '/api/onboarding/otp/verify', { channel: 'sms', code: '000000' === reg.body.otp.sandboxCode ? '111111' : '000000' })).body.error.code, 'otp_wrong');
  const ok = await call('POST', '/api/onboarding/otp/verify', { channel: 'sms', code: reg.body.otp.sandboxCode });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.verified, 'mobile');
});

test('M13, L12: interest is summed on Home instead of filling Recent activity; history can leave it out', async () => {
  const Sav = await import('../server/engines/savings.js');
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'M13 interest', target: '1000' }, { token: alex })).body;
  await h.call('POST', `/api/savings/goals/${goal.id}/deposit`, { amount: '500.00' }, { token: alex, idem: key() });
  Sav.accrueInterest('m13-a'); Sav.accrueInterest('m13-b');
  const d = (await h.call('GET', '/api/dashboard', null, { token: alex })).body;
  assert.ok(d.recent.length > 0);
  assert.ok(d.recent.every(t => t.type !== 'interest'), 'no daily interest rows in Recent activity');
  const m = new Date(Date.now() + 8 * 3600e3), monthStart = Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1) - 8 * 3600e3;   // Manila month
  const interest = h.db.one("SELECT COALESCE(SUM(amount_minor - fee_minor), 0) s FROM transactions WHERE user_id = ? AND type = 'interest' AND status = 'completed' AND created_at >= ?", userRow(ALEX).id, monthStart).s;
  assert.ok(interest > 0); assert.equal(d.interestMonthMinor, interest);
  // total = every open account, the same figure as the Accounts screen
  const accounts = (await h.call('GET', '/api/accounts', null, { token: alex })).body;
  assert.equal(d.totalMinor, accounts.reduce((s, a) => s + a.currentMinor, 0));
  const hist = async q => (await h.call('GET', '/api/transactions?' + q, null, { token: alex })).body.items;
  assert.ok((await hist('limit=200&type=interest')).length >= 2);
  assert.equal((await hist('limit=200&exclude=interest')).filter(t => t.type === 'interest').length, 0);
  // several types in one comma list (Activity filters, L9)
  const two = await hist('limit=200&type=interest,savings_deposit');
  assert.ok(two.some(t => t.type === 'interest') && two.some(t => t.type === 'savings_deposit') && two.every(t => ['interest', 'savings_deposit'].includes(t.type)));
  // M11: a goal account says which goal it belongs to (closed from Savings, not Accounts)
  assert.equal((await h.call('GET', '/api/accounts/' + goal.accountId, null, { token: alex })).body.goalId, goal.id);
  await h.call('POST', `/api/savings/goals/${goal.id}/close`, { pin: '147258' }, { token: alex });
  assert.equal((await trial()).balanced, true);
});

test('M17, L17: an overdue goal can still be edited; raising the target un-reaches it', async () => {
  const goal = (await h.call('POST', '/api/savings/goals', { name: 'M17 goal', target: '100', targetDate: '2099-01-01' }, { token: alex })).body;
  h.db.run("UPDATE savings_goals SET target_date = '2020-01-01' WHERE id = ?", goal.id);   // the date has passed
  const edit = body => h.call('PATCH', '/api/savings/goals/' + goal.id, body, { token: alex });
  const same = await edit({ name: 'M17 renamed', target: '100', targetDate: '2020-01-01' });
  assert.equal(same.status, 200, JSON.stringify(same.body)); assert.equal(same.body.name, 'M17 renamed');
  assert.equal((await edit({ name: 'M17 renamed' })).status, 200, 'date not sent');
  assert.equal((await edit({ targetDate: '2021-05-05' })).body.error.code, 'date', 'a new date must not be in the past');
  // reach it, then raise the target
  await h.call('POST', `/api/savings/goals/${goal.id}/deposit`, { amount: '100.00' }, { token: alex, idem: key() });
  assert.equal(h.db.one('SELECT status FROM savings_goals WHERE id = ?', goal.id).status, 'completed');
  const raised = await edit({ target: '500' });
  assert.equal(raised.body.status, 'active', 'no longer reached');
  assert.equal((await edit({ target: '100' })).body.status, 'completed', 'lowered to what is saved: reached again');
  await h.call('POST', `/api/savings/goals/${goal.id}/close`, { pin: '147258' }, { token: alex });
});

test('L32: "Total saved" leaves out time-deposit money and reports it separately', async () => {
  const before = (await h.call('GET', '/api/savings', null, { token: alex })).body;
  const r = await h.call('POST', '/api/deposits', { sourceAccountId: acc[0].id, amount: '10000.00', months: 3, pin: '147258' }, { token: alex, idem: key() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = (await h.call('GET', '/api/savings', null, { token: alex })).body;
  assert.equal(after.totalMinor, before.totalMinor, 'the deposit is not counted as savings');
  assert.equal(after.lockedMinor, (before.lockedMinor || 0) + 1_000_000);
  const a = (await h.call('GET', '/api/deposits/' + r.body.id, null, { token: alex })).body;
  const accId = h.db.one('SELECT account_id FROM time_deposits WHERE id = ?', r.body.id).account_id;
  assert.equal((await h.call('GET', '/api/accounts/' + accId, null, { token: alex })).body.timeDepositId, a.id, 'M11: closed from Time deposits');
  await h.call('POST', `/api/deposits/${r.body.id}/break`, { pin: '147258' }, { token: alex });
});

test('M20: unread count and "Mark all read" follow the selected kind', async () => {
  const Notif = await import('../server/engines/notifications.js');
  const uid = userRow(MAYA).id;
  await h.call('POST', '/api/notifications/read-all', {}, { token: maya });
  Notif.notify(uid, 'security', 'M20 security', 'x'); Notif.notify(uid, 'transaction', 'M20 payment', 'y'); Notif.notify(uid, 'transaction', 'M20 payment 2', 'z');
  const list = async kind => (await h.call('GET', '/api/notifications' + (kind ? '?kind=' + kind : ''), null, { token: maya })).body;
  assert.equal((await list('transaction')).unread, 2);
  assert.equal((await list('security')).unread, 1);
  assert.equal((await list()).unread, 3); assert.equal((await list('security')).unreadAll, 3);
  const r = await h.call('POST', '/api/notifications/read-all', { kind: 'transaction' }, { token: maya });
  assert.equal(r.body.unreadAll, 1);
  assert.equal((await list('security')).unread, 1, 'other kinds stay unread');
  assert.equal((await list('transaction')).unread, 0);
});

test('M22, L28: a split lists each person with their status; request reminders say where they lead', async () => {
  h.db.run('UPDATE money_requests SET created_at = created_at - ? WHERE payer_id = ?', 2 * DAY, userRow(MAYA).id);   // outside the per-person daily cap
  const since = Date.now();
  const s = await h.call('POST', '/api/requests/split', { title: 'M22 dinner', amount: '300.00', people: ['09179876543'], includeMe: true }, { token: alex });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const split = (await h.call('GET', '/api/requests', null, { token: alex })).body.splits.find(x => x.id === s.body.id);
  assert.equal(split.requests.length, 1);
  const p = split.requests[0];
  assert.deepEqual([p.person, p.status, p.amountMinor], ['Maya S.', 'open', 15_000]);
  const n = h.db.one("SELECT data FROM notifications WHERE user_id = ? AND kind = 'reminder' AND created_at >= ? ORDER BY created_at DESC", userRow(MAYA).id, since);
  assert.deepEqual(JSON.parse(n.data), { requestId: p.id, link: '/requests?tab=pay' });
  // remind and cancel one person of the split
  assert.equal((await h.call('POST', `/api/requests/${p.id}/remind`, {}, { token: alex })).status, 200);
  assert.equal((await h.call('POST', `/api/requests/${p.id}/cancel`, {}, { token: alex })).body.status, 'cancelled');
  assert.equal((await h.call('GET', '/api/requests', null, { token: alex })).body.splits.find(x => x.id === s.body.id).requests[0].status, 'cancelled');
  // L28: schedule reminders carry the schedule kind
  const Pay = await import('../server/engines/payments.js');
  const coop = await coopBiller();
  const sch = await h.call('POST', '/api/schedules', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '100.00', frequency: 'monthly', startAt: Date.now() + 2 * DAY, pin: '147258' }, { token: alex });
  h.db.run('UPDATE scheduled_payments SET next_run_at = ? WHERE id = ?', Date.now() + 23.5 * 3600e3, sch.body.id);
  Pay.remindSchedules();
  const rn = h.db.one("SELECT data FROM notifications WHERE user_id = ? AND title = 'Bill due tomorrow' ORDER BY created_at DESC", userRow(ALEX).id);
  assert.deepEqual(JSON.parse(rn.data), { scheduleId: sch.body.id, scheduleKind: 'bill' });
  await h.call('POST', `/api/schedules/${sch.body.id}/cancel`, {}, { token: alex });
});

test('L20: a QR shows the fee that will be charged', async () => {
  const m = (await h.call('GET', '/api/sandbox/merchants', null, { token: alex })).body[0];
  const r = await h.call('POST', '/api/qr/resolve', { payload: m.payload }, { token: alex });
  assert.equal(r.status, 200);
  const Risk = await import('../server/engines/risk.js');
  assert.equal(r.body.feeMinor, Risk.feeFor('qr'));
});

test('L26, L27, L30: code resend needs no second PIN; the current PIN is checked first; one data request at a time', async () => {
  // L26
  const st = await h.call('POST', '/api/profile/contact/start', { type: 'email', value: 'l26.new@example.test', pin: '258369' }, { token: maya });
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal((await h.call('POST', '/api/profile/contact/resend', { challengeId: st.body.challengeId }, { token: maya })).body.error.code, 'otp_cooldown');
  h.db.run('UPDATE otp_challenges SET created_at = created_at - 60000 WHERE destination = ?', 'l26.new@example.test');
  const re = await h.call('POST', '/api/profile/contact/resend', { challengeId: st.body.challengeId }, { token: maya });
  assert.equal(re.status, 200, JSON.stringify(re.body)); assert.notEqual(re.body.challengeId, st.body.challengeId);
  assert.equal((await h.call('POST', '/api/profile/contact/resend', { challengeId: st.body.challengeId }, { token: alex })).body.error.code, 'otp_invalid', 'only for the same customer');
  assert.equal((await h.call('POST', '/api/profile/contact/verify', { challengeId: st.body.challengeId, code: st.body.sandboxCode }, { token: maya })).body.error.code, 'otp_invalid', 'the old code is replaced');
  // L27
  const wrong = await h.call('POST', '/api/security/pin/verify', { pin: '000001' }, { token: maya });
  assert.equal(wrong.body.error.code, 'wrong_pin');
  assert.equal(userRow(MAYA).failed_pins, 1, 'counts toward the lockout');
  assert.equal((await h.call('POST', '/api/security/pin/verify', { pin: '258369' }, { token: maya })).status, 200);
  h.db.run('UPDATE users SET failed_pins = 0 WHERE mobile = ?', MAYA);
  // L30
  const a = (await h.call('POST', '/api/privacy/export', {}, { token: maya })).body;
  const b = (await h.call('POST', '/api/privacy/export', {}, { token: maya })).body;
  assert.equal(b.reference, a.reference); assert.equal(b.existing, true);
  assert.equal(h.db.one("SELECT COUNT(*) n FROM support_tickets WHERE user_id = ? AND subject LIKE 'Data access%'", userRow(MAYA).id).n, 1);
});

test('L37: schedule dates follow Manila time whatever the server time zone', async () => {
  const Pay = await import('../server/engines/payments.js');
  const { manilaDay } = await import('../server/lib/util.js');
  const tz = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const jan31 = Date.parse('2027-01-31T08:00:00+08:00');
    assert.equal(Pay.nextRun(jan31, 'monthly', 31), Date.parse('2027-02-28T08:00:00+08:00'));
    assert.equal(Pay.nextRun(Pay.nextRun(jan31, 'monthly', 31), 'monthly', 31), Date.parse('2027-03-31T08:00:00+08:00'));
    assert.equal(Pay.nextRun(jan31, 'weekly'), Date.parse('2027-02-07T08:00:00+08:00'));
    assert.equal(manilaDay(Date.parse('2027-03-01T07:00:00+08:00')), 1, 'Feb 28 in UTC / New York, Mar 1 in Manila');
    // a bill scheduled for 08:00 Manila on the 1st is anchored on the 1st
    const coop = await coopBiller();
    const start = Date.parse(new Date(Date.now() + 40 * DAY).toISOString().slice(0, 8) + '01T08:00:00+08:00');
    const s = await h.call('POST', '/api/schedules', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '100.00', frequency: 'monthly', startAt: start, pin: '147258' }, { token: alex });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(JSON.parse(h.db.one('SELECT payload FROM scheduled_payments WHERE id = ?', s.body.id).payload).anchorDay, 1);
    await h.call('POST', `/api/schedules/${s.body.id}/cancel`, {}, { token: alex });
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});

test('H18: the service worker precaches every screen module, the QR libraries and the onboarding art, never the back office', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs');
  const pub = new URL('../public/', import.meta.url);
  const sw = readFileSync(new URL('sw.js', pub), 'utf8');
  const screens = JSON.parse(/const SCREENS = (\[[^\]]*\])/.exec(sw)[1].replace(/'/g, '"'));
  const onDisk = readdirSync(new URL('js/screens/', pub)).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3)).sort();
  assert.deepEqual([...screens].sort(), onDisk, 'SCREENS in sw.js lists every public/js/screens/*.js');
  const app = readFileSync(new URL('js/app.js', pub), 'utf8');
  assert.deepEqual([...app.matchAll(/import\('\.\/screens\/(\w+)\.js'\)/g)].map(m => m[1]).sort(), onDisk, 'app.js imports the same screens');
  const shell = [...sw.slice(sw.indexOf('const SHELL = ['), sw.indexOf('];', sw.indexOf('const SHELL = ['))).matchAll(/'(\/[^']*)'/g)].map(m => m[1]).filter(p => /\.(js|css|svg|json|html|webmanifest)$/.test(p) && !p.includes('${'));
  for (const v of readdirSync(new URL('vendor/', pub))) assert.ok(shell.includes('/vendor/' + v), v);
  for (const v of readdirSync(new URL('img/onboarding/', pub))) assert.ok(shell.includes('/img/onboarding/' + v), v);
  for (const p of shell) assert.ok(existsSync(new URL('.' + p, pub)), p + ' exists');
  assert.ok(!shell.some(p => p.includes('admin')), 'no back-office file is cached');
  assert.match(sw, /p === '\/js\/admin\.js'/);
  assert.doesNotMatch(sw, /averon-shell-v1'/, 'cache version bumped');
});

// ----- batch 4: back office, production safety, last hygiene items --------------------------------
test('H14: a customer limit change is validated on the server (per transaction too), at request and again at approval', async () => {
  const { mk, ck } = await staff();
  const userId = userRow(ALEX).id;
  const ask = payload => h.call('POST', '/admin/api/approvals', { action: 'set_customer_limit', reason: 'Customer request', payload: { userId, channel: 'instapay', ...payload } }, { token: mk });
  for (const [p, why] of [
    [{ dailyMinor: 2_000_000 }, 'missing per-transaction limit'],
    [{ dailyMinor: 2_000_000, perTxnMinor: -100 }, 'negative'],
    [{ dailyMinor: 2_000_000, perTxnMinor: 0 }, 'zero'],
    [{ dailyMinor: 2_000_000, perTxnMinor: 10.5 }, 'not whole centavos'],
    [{ dailyMinor: 9_000_000, perTxnMinor: 6_000_000 }, 'above the channel per-transaction maximum (₱50,000)'],
    [{ dailyMinor: 1_000_000, perTxnMinor: 2_000_000 }, 'above the daily limit'],
    [{ dailyMinor: 20_000_000, perTxnMinor: 1_000_000 }, 'daily above the channel maximum']
  ]) { const r = await ask(p); assert.equal(r.status, 422, why); assert.equal(r.body.error.code, 'limit', why); }
  // a request stored before these checks existed (or tampered with) is refused when approved
  const apId = 'ap_h14_' + Date.now();
  h.db.run("INSERT INTO admin_approvals (id, action, payload, reason, maker_id, status, created_at) VALUES (?, 'set_customer_limit', ?, 'old', ?, 'pending', ?)",
    apId, JSON.stringify({ userId, channel: 'instapay', dailyMinor: 2_000_000, perTxnMinor: 9_000_000 }), h.db.one("SELECT id FROM admin_users WHERE email = 'maker@bank.test'").id, Date.now());
  const d = await h.call('POST', `/admin/api/approvals/${apId}/decide`, { decision: 'approve' }, { token: ck });
  assert.equal(d.status, 422); assert.equal(h.db.one('SELECT status FROM admin_approvals WHERE id = ?', apId).status, 'failed');
  assert.notEqual(h.db.one("SELECT per_txn_minor FROM transaction_limits WHERE user_id = ? AND channel = 'instapay'", userId)?.per_txn_minor, 9_000_000);
});

test('H15: the back office is told which transactions can be reversed or refunded, and how much is left', async () => {
  const { mk } = await staff();
  const coop = await coopBiller();
  const bill = (await h.call('POST', '/api/bills/pay', { accountId: acc[0].id, billerId: coop.id, reference: '12345678', amount: '40.00', pin: '147258' }, { token: alex, idem: key() })).body;
  assert.equal(bill.status, 'completed', JSON.stringify(bill));
  const incoming = (await h.call('POST', '/api/sandbox/incoming', { amount: '5.00' }, { token: alex })).body;
  const list = async () => (await h.call('GET', '/admin/api/transactions', null, { token: mk })).body;
  let rows = await list();
  const row = id => rows.find(t => t.id === id);
  assert.deepEqual([row(bill.id).reversible, row(bill.id).refundable, row(bill.id).refundableMinor], [true, true, 4000]);
  assert.deepEqual([row(incoming.id).reversible, row(incoming.id).refundable], [false, false], 'money received is neither');
  const cust = (await h.call('GET', '/admin/api/customers/' + userRow(ALEX).id, null, { token: mk })).body;
  assert.equal(cust.transactions.find(t => t.id === bill.id).refundableMinor, 4000, 'customer detail carries the same flags');
  // what the flags say is what the server accepts
  const ask = (action, payload) => h.call('POST', '/admin/api/approvals', { action, reason: 'Check flags', payload }, { token: mk });
  assert.equal((await ask('reverse_transaction', { transactionId: incoming.id })).body.error.code, 'not_reversible');
  assert.equal((await ask('refund_transaction', { transactionId: incoming.id, amount: '1.00' })).body.error.code, 'not_refundable');
  assert.equal((await ask('refund_transaction', { transactionId: bill.id, amount: '40.01' })).body.error.code, 'refund_too_large');
  const Tx = await import('../server/engines/transactions.js');
  Tx.refundTransaction(bill.id, 1500, 'part');
  rows = await list();
  assert.deepEqual([row(bill.id).reversible, row(bill.id).refundableMinor], [false, 2500], 'partly refunded: refund the rest, no reversal');
  assert.equal((await ask('reverse_transaction', { transactionId: bill.id })).body.error.code, 'not_reversible');
  Tx.refundTransaction(bill.id, 2500, 'rest');
  rows = await list();
  assert.deepEqual([row(bill.id).status, row(bill.id).refundable], ['refunded', false]);
});

test('H17: the staff reason for a status change never reaches the customer', async () => {
  const { mk, ck } = await staff();
  const Acc = await import('../server/engines/accounts.js');
  const a = Acc.openAccount(userRow(MAYA).id, 'savings', 'H17 pocket');
  const change = async (status, reason, customerMessage) => {
    const r = await h.call('POST', '/admin/api/approvals', { action: 'restrict_account', reason, payload: { accountId: a.id, status, customerMessage } }, { token: mk });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await h.call('POST', `/admin/api/approvals/${r.body.id}/decide`, { decision: 'approve' }, { token: ck })).body.status, 'approved');
  };
  const mine = async () => (await h.call('GET', '/api/accounts', null, { token: maya })).body.find(x => x.id === a.id);
  await change('frozen', 'Internal: suspected mule account, case 4471');
  let v = await mine();
  assert.equal(v.status, 'frozen'); assert.equal(v.restrictionReason, undefined);
  assert.equal(v.statusMessage, Acc.STATUS_MESSAGES.frozen, 'a fixed text per status');
  assert.doesNotMatch(JSON.stringify(v) + JSON.stringify((await h.call('GET', '/api/accounts/' + a.id, null, { token: maya })).body), /mule|4471/);
  await change('restricted', 'Internal: KYC refresh overdue', 'Please update your ID in the app to lift this restriction.');
  v = await mine();
  assert.equal(v.statusMessage, 'Please update your ID in the app to lift this restriction.');
  const n = h.db.one("SELECT body FROM notifications WHERE user_id = ? AND title = 'Account status changed' ORDER BY created_at DESC LIMIT 1", userRow(MAYA).id);
  assert.doesNotMatch(n.body, /KYC refresh overdue/);
  const staffSees = (await h.call('GET', '/admin/api/customers/' + userRow(MAYA).id, null, { token: ck })).body.accounts.find(x => x.id === a.id);
  assert.equal(staffSees.restrictionReason, 'Internal: KYC refresh overdue', 'the back office still shows the internal reason');
  await change('active', 'Resolved');
  assert.equal((await mine()).statusMessage, null);
});

test('M25: a held payment approved through the back office that fails when it runs is recorded as such', async () => {
  const { ck } = await staff();
  const Acc = await import('../server/engines/accounts.js');
  const Tx = await import('../server/engines/transactions.js');
  const temp = Acc.openAccount(userRow(MAYA).id, 'savings', 'Temp M25b');
  const t = withHeldPayments(ALEX, () => Tx.sendMoney({ user: userRow(ALEX), source: accRow(acc[0].id), dest: accRow(temp.id), type: 'transfer_p2p', rail: 'lux', category: 'transfer',
    amountMinor: 2600, counterpartyName: 'Maya S.', counterpartyKey: temp.account_number, idempotencyKey: key() }));
  assert.equal(t.status, 'pending');
  h.db.run("UPDATE bank_accounts SET status = 'closed' WHERE id = ?", temp.id);
  const rv = h.db.one("SELECT id FROM compliance_reviews WHERE subject_id = ? AND status = 'open'", t.id);
  const r = await h.call('POST', `/admin/api/reviews/${rv.id}/decide`, { decision: 'approve', notes: 'Looks fine' }, { token: ck });
  assert.equal(r.status, 200); assert.equal(r.body.transactionStatus, 'failed'); assert.match(r.body.failureReason, /can no longer receive/);
  const row = h.db.one('SELECT status, notes FROM compliance_reviews WHERE id = ?', rv.id);
  assert.equal(row.status, 'approved'); assert.match(row.notes, /^Looks fine \[Approved, but the payment failed when it ran/);
});

test('P1: the run mode is never guessed; production needs real secrets', async () => {
  const { resolveMode, requireSecret, config } = await import('../server/config.js');
  assert.equal(config.mode, 'sandbox');
  assert.throws(() => resolveMode({}, ['node', 'server/index.js']), /Run mode not set/);
  assert.equal(resolveMode({}, ['node', 'server/index.js', '--sandbox']), 'sandbox', 'npm start / npm run dev pass --sandbox');
  assert.equal(resolveMode({ APP_MODE: 'production' }, ['node', 'server/index.js']), 'production');
  assert.throws(() => resolveMode({ APP_MODE: 'prod' }, []), /must be "sandbox" or "production"/);
  assert.throws(() => resolveMode({ APP_MODE: 'production' }, ['--sandbox']), /contradicts/);
  assert.throws(() => requireSecret('TOKEN_KEY', undefined, 'production'), /Missing required secret TOKEN_KEY/);
  assert.throws(() => requireSecret('TOKEN_KEY', 'short', 'production'), /too short/);
  assert.equal(requireSecret('TOKEN_KEY', 'x'.repeat(64), 'production'), 'x'.repeat(64));
  const pkg = JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const s of ['start', 'dev', 'seed']) assert.match(pkg.scripts[s], /--sandbox/, s);
  const { bootstrapAdmin } = await import('../server/seed.js');
  assert.equal(bootstrapAdmin({ ADMIN_BOOTSTRAP_EMAIL: 'x@y.z', ADMIN_BOOTSTRAP_PASSWORD: 'long-enough-pass' }), false, 'only when there are no staff at all');
  // the app shows the package version (L40)
  assert.equal((await h.call('GET', '/api/config')).body.version, pkg.version);
});

test('P2: sandbox money tools exist only in sandbox mode and are capped', async () => {
  const { Router } = await import('../server/lib/http.js');
  const { mountSandbox, SANDBOX_INCOMING_MAX_MINOR } = await import('../server/api/routes.js');
  const off = new Router();
  assert.equal(mountSandbox(off, { sandbox: false }), false);
  for (const p of ['/api/sandbox/incoming', '/api/sandbox/card-purchase', '/api/sandbox/otc-confirm/x', '/api/sandbox/card-letter/x']) assert.equal(off.match('POST', p), null, p);
  const on = new Router();
  assert.equal(mountSandbox(on, { sandbox: true }), true);
  assert.ok(on.match('POST', '/api/sandbox/incoming'));
  assert.equal(SANDBOX_INCOMING_MAX_MINOR, 10_000_000);
  const big = await h.call('POST', '/api/sandbox/incoming', { amount: '100000.01' }, { token: alex });
  assert.equal(big.status, 422); assert.equal(big.body.error.code, 'sandbox_cap');
  const k = key();
  const a = await h.call('POST', '/api/sandbox/incoming', { amount: '1.00' }, { token: alex, idem: k });
  const b = await h.call('POST', '/api/sandbox/incoming', { amount: '1.00' }, { token: alex, idem: k });
  assert.equal(b.body.id, a.body.id); assert.equal(b.body.replayed, true);
  // card purchase honours the Idempotency-Key
  const card = (await h.call('GET', '/api/cards', null, { token: alex })).body.find(c => c.status === 'active');
  assert.ok(card, 'the demo customer has an active card');
  const k2 = key();
  const p1 = await h.call('POST', '/api/sandbox/card-purchase', { cardId: card.id, amount: '3.00', merchant: 'Shop' }, { token: alex, idem: k2 });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  const p2 = await h.call('POST', '/api/sandbox/card-purchase', { cardId: card.id, amount: '3.00', merchant: 'Shop' }, { token: alex, idem: k2 });
  assert.equal(p2.body.id, p1.body.id); assert.equal(p2.body.replayed, true);
  assert.equal((await h.call('POST', '/api/sandbox/card-purchase', { cardId: card.id, amount: '4.00', merchant: 'Shop' }, { token: alex, idem: k2 })).status, 409);
});

test('P4: the client address comes from X-Forwarded-For only when TRUST_PROXY is set', async () => {
  const { clientIp } = await import('../server/lib/http.js');
  const req = { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.2' }, socket: { remoteAddress: '10.0.0.2' } };
  assert.equal(clientIp(req, false), '10.0.0.2', 'default: the socket address');
  assert.equal(clientIp(req, true), '203.0.113.7', 'behind a trusted proxy: the first forwarded address');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '<script>' }, socket: { remoteAddress: '10.0.0.2' } }, true), '10.0.0.2', 'garbage falls back');
  const { config } = await import('../server/config.js');
  assert.equal(config.trustProxy, false);
});

test('P5: statement CSV cells cannot run as formulas; the printable statement runs no script without its nonce', async () => {
  const { csvCell } = await import('../server/engines/reports.js');
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  for (const v of ['+cmd', '-2+3', '@SUM(A1)', '\tx', '\rx']) assert.ok(csvCell(v).replace(/^"/, '').startsWith("'"), JSON.stringify(v));
  assert.equal(csvCell('-125.50'), '-125.50', 'negative amounts stay numbers');
  assert.equal(csvCell('Kape Corner'), 'Kape Corner');
  const now = new Date();
  for (const format of ['html', 'csv']) {
    const d = await h.call('POST', `/api/accounts/${acc[0].id}/statements/${now.getFullYear()}/${now.getMonth()}/download`, { format }, { token: alex });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const r = await fetch(h.base + d.body.url);
    const csp = r.headers.get('content-security-policy'), body = await r.text();
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/, format);
    if (format === 'html') {
      const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
      assert.ok(nonce, 'a per-response nonce');
      assert.ok(body.includes(`<script nonce="${nonce}">`)); assert.match(body, /id="print"/);
      assert.equal((body.match(/<script/g) || []).length, 1);
    } else assert.match(csp, /script-src 'none'/);
  }
});

test('P6: a sign-up that verified nothing does not reserve the mobile or email for good', async () => {
  const reg = (mobile, email, dev) => h.call('POST', '/api/auth/register', { mobile, email, password: 'Sandbox1234', acceptTerms: true, deviceId: dev, deviceName: 'Test' });
  const first = await reg('09175550166', 'p6.squat@example.test', 'p6-device-00000001');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const firstId = first.body.user.id;
  assert.equal((await reg('09175550166', 'p6.owner@example.test', 'p6-device-00000002')).body.error.code, 'already_registered', 'a fresh sign-up still holds it');
  h.db.run('UPDATE users SET created_at = created_at - ? WHERE id = ?', 31 * 60e3, firstId);
  const owner = await reg('09175550166', 'p6.owner@example.test', 'p6-device-00000002');
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.equal(h.db.one('SELECT id FROM users WHERE id = ?', firstId), null, 'the abandoned row is gone');
  assert.equal(h.db.one('SELECT COUNT(*) n FROM customer_profiles WHERE user_id = ?', firstId).n, 0, 'and the rows that belonged to it');
  // a verified contact keeps its reservation
  const v = await h.call('POST', '/api/onboarding/otp/verify', { challengeId: owner.body.otp.challengeId, code: owner.body.otp.sandboxCode }, { token: owner.body.accessToken });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  h.db.run('UPDATE users SET created_at = created_at - ? WHERE id = ?', 2 * DAY, owner.body.user.id);
  assert.equal((await reg('09175550166', 'p6.other@example.test', 'p6-device-00000003')).body.error.code, 'already_registered');
  // the cleanup job: onboarding users with no verified contact after 24 h, nothing else
  const Auth = await import('../server/engines/auth.js');
  const stale = await reg('09175550155', 'p6.stale@example.test', 'p6-device-00000004');
  const young = await reg('09175550144', 'p6.young@example.test', 'p6-device-00000005');
  h.db.run('UPDATE users SET created_at = created_at - ? WHERE id = ?', 25 * 3600e3, stale.body.user.id);
  assert.ok(Auth.purgeAbandonedSignups() >= 1);
  assert.equal(h.db.one('SELECT id FROM users WHERE id = ?', stale.body.user.id), null);
  assert.ok(h.db.one('SELECT id FROM users WHERE id = ?', young.body.user.id), 'younger than 24 h: kept');
  assert.ok(h.db.one('SELECT id FROM users WHERE id = ?', owner.body.user.id), 'verified a contact: kept');
  assert.ok(userRow(ALEX), 'customers with accounts are never touched');
});

test('NS3: the forgot-password resend wait is per typed identifier, so it cannot link a mobile to an email', async () => {
  h.db.run('UPDATE otp_challenges SET created_at = created_at - 60000');
  const forgot = identifier => h.call('POST', '/api/auth/forgot', { identifier });
  const C2 = '+639175550199';
  assert.equal((await forgot('09175550199')).status, 200);
  const sameAccountEmail = await forgot(userRow(C2).email), unknownEmail = await forgot('ns3.nobody@example.test');
  assert.deepEqual([sameAccountEmail.status, unknownEmail.status], [200, 200], 'email right after mobile: same reply whether or not it is the same account');
  assert.deepEqual([(await forgot('09175550199')).body.error.code, (await forgot('ns3.nobody@example.test')).body.error.code], ['otp_cooldown', 'otp_cooldown']);
});

test('L40: a contact change that lost a race to another account ends in a clean 409; a failing job step never throws', async () => {
  const st = await h.call('POST', '/api/profile/contact/start', { type: 'email', value: 'l40.race@example.test', pin: '147258' }, { token: alex });
  assert.equal(st.status, 200, JSON.stringify(st.body));
  const other = h.db.one("SELECT id, email FROM users WHERE email = 'p6.owner@example.test'");
  h.db.run('UPDATE users SET email = ? WHERE id = ?', 'l40.race@example.test', other.id);
  const v = await h.call('POST', '/api/profile/contact/verify', { challengeId: st.body.challengeId, code: st.body.sandboxCode }, { token: alex });
  assert.equal(v.status, 409); assert.equal(v.body.error.code, 'in_use');
  assert.notEqual(userRow(ALEX).email, 'l40.race@example.test');
  h.db.run('UPDATE users SET email = ? WHERE id = ?', other.email, other.id);
  const jobs = await import('../server/jobs.js');
  assert.doesNotThrow(() => jobs.tick());
});

test('L40: PNG app icons (192 and 512) are in the manifest, the apple-touch-icon and the offline shell', async () => {
  const { readFileSync } = await import('node:fs');
  const pub = new URL('../public/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', pub), 'utf8'));
  const sw = readFileSync(new URL('sw.js', pub), 'utf8'), index = readFileSync(new URL('index.html', pub), 'utf8');
  for (const s of [192, 512]) {
    const png = readFileSync(new URL(`img/brand/icon-${s}.png`, pub));
    assert.equal(png.toString('latin1', 1, 4), 'PNG');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [s, s], `icon-${s}.png is ${s}x${s}`);
    assert.ok(manifest.icons.some(i => i.src === `/img/brand/icon-${s}.png` && i.sizes === `${s}x${s}` && i.type === 'image/png'));
    assert.ok(sw.includes(`'/img/brand/icon-${s}.png'`), 'precached');
  }
  assert.match(index, /rel="apple-touch-icon" href="\/img\/brand\/icon-192\.png"/);
  assert.doesNotMatch(sw, /averon-shell-v2'/, 'cache version bumped again');
});

test('CORS: the Android app origin may call the customer API; unknown origins and the back office get no CORS headers', async () => {
  const { config, allowedOrigins, APP_ORIGINS } = await import('../server/config.js');
  assert.deepEqual(config.allowedOrigins, APP_ORIGINS, 'sandbox default: the app origins');
  assert.deepEqual(allowedOrigins(undefined, 'production'), [], 'production: same origin only unless set');
  assert.deepEqual(allowedOrigins('', 'sandbox'), [], 'set but empty: none');
  assert.deepEqual(allowedOrigins(' https://App.example.com/ ,*, http://x/path, capacitor://localhost', 'production'), ['https://app.example.com', 'capacitor://localhost'], 'exact origins only, never a wildcard');
  const raw = (method, path, headers = {}, body) => fetch(h.base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body });
  // allowed origin: simple and authenticated requests carry the CORS headers and the security headers
  for (const origin of APP_ORIGINS) {
    const r = await raw('GET', '/api/config', { origin });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), origin);
    assert.match(r.headers.get('vary') || '', /Origin/);
    assert.equal(r.headers.get('access-control-allow-credentials'), null, 'no credentials');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
  const me = await raw('GET', '/api/me', { origin: 'http://localhost', authorization: 'Bearer ' + alex });
  assert.equal(me.status, 200);
  assert.equal(me.headers.get('access-control-allow-origin'), 'http://localhost');
  const denied = await raw('GET', '/api/me', { origin: 'http://localhost' });
  assert.equal(denied.status, 401, 'CORS never replaces authentication');
  assert.equal(denied.headers.get('access-control-allow-origin'), 'http://localhost', 'errors are readable by the app');
  // unknown origin: no CORS headers (the browser blocks the read)
  const evil = await raw('GET', '/api/config', { origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.match(evil.headers.get('vary') || '', /Origin/);
  // preflight
  const pre = await raw('OPTIONS', '/api/transfers', { origin: 'http://localhost', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type, idempotency-key' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost');
  for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) assert.ok(pre.headers.get('access-control-allow-methods').split(/, */).includes(m), m);
  for (const x of ['content-type', 'authorization', 'idempotency-key']) assert.match(pre.headers.get('access-control-allow-headers'), new RegExp(x));
  assert.equal(pre.headers.get('x-frame-options'), 'DENY', 'security headers on the preflight too');
  const preEvil = await raw('OPTIONS', '/api/transfers', { origin: 'https://evil.example', 'access-control-request-method': 'POST' });
  assert.equal(preEvil.status, 403);
  assert.equal(preEvil.headers.get('access-control-allow-origin'), null);
  assert.equal(preEvil.headers.get('access-control-allow-methods'), null);
  // the back office and the static app are not opened to other origins
  const adm = await raw('OPTIONS', '/admin/api/me', { origin: 'http://localhost', 'access-control-request-method': 'GET' });
  assert.equal(adm.headers.get('access-control-allow-origin'), null);
  const page = await raw('GET', '/', { origin: 'http://localhost' });
  assert.equal(page.headers.get('access-control-allow-origin'), null);
  // rate limits still apply to cross-origin calls (and the 429 stays readable by the app)
  const { rateLimit } = await import('../server/lib/http.js');
  const lim = rateLimit('cors-test', 1, 60e3), ctx = { ip: 'cors' };
  for (let i = 0; i < 100; i++) lim(ctx); // RATE_LIMIT_SCALE=100 in tests
  assert.throws(() => lim(ctx), /Too many requests/);
});

test('Android app: API calls go through apiBase(); the web build keeps same-origin paths and the service worker is web-only', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const pub = new URL('../public/', import.meta.url);
  const read = p => readFileSync(new URL(p, pub), 'utf8');
  const api = read('js/api.js');
  assert.match(api, /fetch\(apiBase\(\) \+ path/);
  assert.match(api, /fetch\(apiBase\(\) \+ '\/api\/auth\/refresh'/);
  assert.match(read('js/native-config.js'), /export const DEFAULT_SERVER = '';/, 'the committed web copy has no server address');
  // no other screen talks to the server with a bare relative /api path
  for (const f of readdirSync(new URL('js/screens/', pub))) assert.doesNotMatch(read('js/screens/' + f), /fetch\(['`]\/api|window\.open\(['`]\/api|href="\/api/, f);
  assert.match(read('js/app.js'), /if \(!isNative\(\) && 'serviceWorker' in navigator\)/);
  // apiBase() is '' on the web (no Capacitor bridge) whatever is saved
  globalThis.localStorage = { getItem: () => 'http://10.0.0.5:4300', setItem() {} };
  globalThis.window = {};
  try {
    const s = await import('../public/js/server.js');
    assert.equal(s.isNative(), false);
    assert.equal(s.apiBase(), '');
    window.Capacitor = { isNativePlatform: () => true };
    assert.equal(s.apiBase(), 'http://10.0.0.5:4300');
    assert.equal(s.normalizeServer(' 192.168.1.10:4300/app '), 'http://192.168.1.10:4300');
    assert.equal(s.normalizeServer('https://bank.example.com/'), 'https://bank.example.com');
    for (const bad of ['', 'javascript:alert(1)', 'ftp://x', 'http://user:pw@x', 'http://']) assert.equal(s.normalizeServer(bad), null, bad);
  } finally { delete globalThis.localStorage; delete globalThis.window; }
});

test('hosted sandbox: SANDBOX_STAFF_PASSWORD validation and the demo-password flag', async () => {
  const { staffPassword } = await import('../server/config.js');
  assert.equal(staffPassword(undefined), null);
  assert.equal(staffPassword('  '), null);
  assert.throws(() => staffPassword('short'), /at least 12/);
  assert.equal(staffPassword('Private-Staff-Pass'), 'Private-Staff-Pass');
  const cfg = (await h.call('GET', '/api/config')).body;
  assert.equal(cfg.demoStaffPassword, true, 'local sandbox without the variable keeps the demo staff password');
});
