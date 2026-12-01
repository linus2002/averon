// Authentication engine: password + PIN hashing (scrypt, PIN peppered), OTP issue/verify,
// opaque session tokens (stored hashed) with idle timeout, refresh-token rotation with reuse
// detection, device trust, biometric challenge/response, lockouts and per-request PIN/biometric
// authorization.
import { timingSafeEqual } from 'node:crypto';
import { one, all, insert, update, run, tx, cascadeDelete } from '../db/index.js';
import { id, now, token, sha256, hmac, otpCode, hashSecret, verifySecret, verifyPin, AppError, bad, encrypt, decrypt, maskMobile, maskEmail } from '../lib/util.js';
import { config } from '../config.js';
import { messaging } from '../adapters/sandbox.js';
import { audit } from './audit.js';
import { notify } from './notifications.js';

const A = config.auth, S = config.session;

/** Constant-time string comparison (secrets, signatures, hashes). */
const sameText = (x, y) => { const a = Buffer.from(String(x ?? '')), b = Buffer.from(String(y ?? '')); return a.length === b.length && timingSafeEqual(a, b); };

// ----- per-account failure counters (rolling window) ------------------------------------------
// Stored in the database (they survive a restart) and keyed by account, never by IP address, so
// switching networks does not reset them.
export const recordFailure = (kind, subject) => insert('auth_failures', { id: id('af_'), kind, subject: String(subject), created_at: now() });
export const recentFailures = (kind, subject, windowMs) => one('SELECT COUNT(*) n FROM auth_failures WHERE kind = ? AND subject = ? AND created_at > ?', kind, String(subject), now() - windowMs).n;
export const clearFailures = (kind, subject) => run('DELETE FROM auth_failures WHERE kind = ? AND subject = ?', kind, String(subject));

// ----- OTP ---------------------------------------------------------------------------
// Wrong codes are also capped per account (per user, or per destination before there is a user)
// across every challenge in a rolling window: requesting a fresh code every 30 s must not give an
// attacker 5 more guesses each time (audit H5).
const otpWrongInWindow = (userId, destination) => one(`SELECT COALESCE(SUM(attempts),0) n FROM otp_challenges WHERE ${userId ? 'user_id' : 'destination'} = ? AND created_at > ?`, userId || destination, now() - A.otpWindowMs).n;
const otpPaused = () => new AppError(429, 'otp_paused', 'Too many wrong codes. For your security, verification codes for this account are paused for 24 hours. Contact support if you need help sooner.');

/** deliver: false creates a decoy challenge (no message is sent and nobody knows the code) so an
 *  unknown account gets exactly the same responses as a real one (forgot password, audit M30). */
/** cooldownKey: what the 30-s resend cooldown is counted on; the destination unless the caller
 *  gives another key (forgot password: what was typed, audit NS3). */
export function issueOtp({ userId = null, channel, destination, purpose, deliver = true, cooldownKey = null }) {
  const recent = cooldownKey
    ? one('SELECT created_at FROM otp_challenges WHERE cooldown_key = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1', cooldownKey, purpose)
    : one('SELECT created_at FROM otp_challenges WHERE destination = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1', destination, purpose);
  if (recent && now() - recent.created_at < A.otpResendMs) throw new AppError(429, 'otp_cooldown', 'Please wait a few seconds before requesting a new code.', { retryAfterMs: A.otpResendMs - (now() - recent.created_at) });
  if (otpWrongInWindow(userId, destination) >= A.otpMaxWrongPerWindow) throw otpPaused();
  const code = otpCode();
  const ch = { id: id('otp_'), user_id: userId, channel, destination, cooldown_key: cooldownKey, purpose, code_hash: sha256(code + config.secrets.tokenKey), attempts: 0, expires_at: now() + A.otpTtlMs, consumed_at: null, created_at: now() };
  insert('otp_challenges', ch);
  const text = `Your ${config.brandName} verification code is ${code}. It expires in 5 minutes. Never share it with anyone.`;
  if (deliver) { if (channel === 'sms') messaging.sms(userId, destination, text); else messaging.email(userId, destination, 'Your verification code', text); }
  return {
    challengeId: ch.id, channel, destinationMasked: channel === 'sms' ? maskMobile(destination) : maskEmail(destination), expiresAt: ch.expires_at,
    // Sandbox only: no real SMS/email gateway is connected, so the code is returned for testing.
    ...(config.sandbox && deliver ? { sandboxCode: code } : {})
  };
}

/**
 * also(ch): optional second factor, checked only when the code is right (e.g. the birth date for a
 * password reset). A wrong second factor counts as a wrong attempt and gets the same message, so
 * the reply never says which of the two was wrong; `label` names both in that message.
 */
export function verifyOtp(challengeId, code, purposePrefix, { also = null, label = 'code' } = {}) {
  if (typeof challengeId !== 'string' || !challengeId) throw bad('otp_invalid', 'This code is not valid. Request a new one.');
  const ch = one('SELECT * FROM otp_challenges WHERE id = ?', challengeId);
  if (!ch || !ch.purpose.startsWith(purposePrefix)) throw bad('otp_invalid', 'This code is not valid. Request a new one.');
  if (ch.consumed_at) throw bad('otp_used', 'This code was already used. Request a new one.');
  if (now() > ch.expires_at) throw bad('otp_expired', 'This code has expired. Request a new one.');
  if (ch.attempts >= A.otpMaxAttempts) throw new AppError(429, 'otp_locked', 'Too many wrong codes. Request a new one.');
  const wrongSoFar = otpWrongInWindow(ch.user_id, ch.destination);
  if (wrongSoFar >= A.otpMaxWrongPerWindow) throw otpPaused();
  if (!sameText(sha256(String(code ?? '') + config.secrets.tokenKey), ch.code_hash) || (also && !also(ch))) {
    run('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ?', ch.id);
    const left = Math.min(A.otpMaxAttempts - ch.attempts - 1, A.otpMaxWrongPerWindow - wrongSoFar - 1);
    throw bad('otp_wrong', left > 0 ? `Wrong ${label}. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many wrong attempts. Request a new code.', { attemptsLeft: left });
  }
  run('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?', now(), ch.id);
  return ch;
}

// ----- account status ----------------------------------------------------------------------
// A customer locked or closed by the bank cannot sign in, unlock, refresh or keep using an
// existing session (audit H6). Checked after the password so the status is not an oracle.
const BLOCKED = {
  locked: ['account_suspended', 'This account is locked. Contact support to unlock it.'],
  closed: ['account_closed', 'This account is closed.']
};
export const isBlocked = user => !!BLOCKED[user?.status];
function assertUsable(user) {
  const b = BLOCKED[user.status];
  if (b) throw new AppError(403, b[0], b[1]);
}

// ----- sessions ----------------------------------------------------------------------
export function createSession(user, { deviceId, deviceName, ip }, family = token(12)) {
  const access = token(32), refresh = token(32);
  const s = {
    id: id('ss_'), user_id: user.id, access_hash: sha256(access), refresh_hash: sha256(refresh), family,
    device_id: deviceId || null, device_name: deviceName || null, ip: ip || null,
    created_at: now(), last_seen_at: now(), access_expires_at: now() + S.accessTtlMs, refresh_expires_at: now() + S.refreshTtlMs,
    revoked_at: null, revoke_reason: null
  };
  insert('sessions', s);
  return { accessToken: access, refreshToken: refresh, expiresAt: s.access_expires_at, sessionId: s.id };
}

export function authenticate(accessToken) {
  if (!accessToken) throw new AppError(401, 'unauthenticated', 'Please sign in.');
  const s = one('SELECT * FROM sessions WHERE access_hash = ?', sha256(accessToken));
  if (!s || s.revoked_at) throw new AppError(401, 'session_revoked', 'Your session ended. Please sign in again.');
  if (now() > s.access_expires_at || now() - s.last_seen_at > S.idleTimeoutMs) throw new AppError(401, 'session_expired', 'Your session expired. Unlock to continue.');
  const user = one('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!user || isBlocked(user)) throw new AppError(401, 'session_revoked', 'This account is no longer active. Contact support.');
  run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now(), s.id);
  return { session: s, user };
}

export function refreshSession(refreshToken) {
  return tx(() => {
    const s = one('SELECT * FROM sessions WHERE refresh_hash = ?', sha256(String(refreshToken || '')));
    if (!s) throw new AppError(401, 'session_revoked', 'Please sign in again.');
    if (s.revoked_at) {
      // A rotated refresh token was presented again: treat as theft and kill the whole family.
      run("UPDATE sessions SET revoked_at = ?, revoke_reason = 'refresh_reuse' WHERE family = ? AND revoked_at IS NULL", now(), s.family);
      audit('system', null, 'session.refresh_reuse_detected', { targetType: 'user', targetId: s.user_id });
      notify(s.user_id, 'security', 'Session ended for your safety', 'We noticed an old sign-in token being reused and signed you out everywhere.');
      throw new AppError(401, 'session_revoked', 'Please sign in again.');
    }
    if (now() > s.refresh_expires_at || now() - s.last_seen_at > S.idleTimeoutMs) throw new AppError(401, 'session_expired', 'Your session expired. Unlock to continue.');
    const user = one('SELECT * FROM users WHERE id = ?', s.user_id);
    if (!user || isBlocked(user)) throw new AppError(401, 'session_revoked', 'This account is no longer active. Contact support.');
    run("UPDATE sessions SET revoked_at = ?, revoke_reason = 'rotated' WHERE id = ?", now(), s.id);
    return createSession(user, { deviceId: s.device_id, deviceName: s.device_name, ip: s.ip }, s.family);
  });
}

export const revokeSession = (sessionId, reason = 'logout') => run('UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL', now(), reason, sessionId);
export const revokeAllSessions = (userId, reason, exceptId = '') => run('UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL', now(), reason, userId, exceptId);
export const activeSessions = userId => all('SELECT id, device_id, device_name, ip, created_at, last_seen_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND refresh_expires_at > ? ORDER BY last_seen_at DESC', userId, now());

// ----- devices -----------------------------------------------------------------------
// A device id is a random value the app creates once per install (public/js/api.js deviceId). It is
// required and must look like one: a missing id used to become a trusted empty string (audit H7).
export const validDeviceId = d => typeof d === 'string' && /^[\w-]{16,80}$/.test(d);
export function assertDeviceId(d) {
  if (!validDeviceId(d)) throw bad('device_required', 'This device could not be recognized. Reload the app and try again.');
  return d;
}
export const deviceRow = (userId, deviceId) => validDeviceId(deviceId) ? one('SELECT * FROM trusted_devices WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL', userId, deviceId) : null;
export function trustDevice(userId, deviceId, name) {
  assertDeviceId(deviceId);
  const ex = one('SELECT * FROM trusted_devices WHERE user_id = ? AND device_id = ?', userId, deviceId);
  if (ex) update('trusted_devices', ex.id, { revoked_at: null, last_seen_at: now(), name: name || ex.name });
  else insert('trusted_devices', { id: id('dv_'), user_id: userId, device_id: deviceId, name: name || 'Unknown device', biometric_key_hash: null, trusted_at: now(), last_seen_at: now(), revoked_at: null });
}
export const listDevices = userId => all('SELECT id, device_id, name, trusted_at, last_seen_at, biometric_key_hash IS NOT NULL biometric FROM trusted_devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC', userId);

/**
 * Quick unlock (PIN or biometrics) needs more than "this device id was trusted once": the device
 * must have been signed in for this user within the refresh lifetime (7 days), and its latest
 * session must not have been ended for a security reason (password reset, recovery, device or
 * session removed, token theft). Signing out or locking keeps the device remembered.
 */
const REMEMBER_REASONS = [null, 'logout', 'rotated'];
function remembered(userId, deviceId) {
  const s = one('SELECT revoke_reason, refresh_expires_at FROM sessions WHERE user_id = ? AND device_id = ? ORDER BY created_at DESC LIMIT 1', userId, deviceId);
  return !!s && s.refresh_expires_at > now() && REMEMBER_REASONS.includes(s.revoke_reason);
}
/** Checks shared by PIN and biometric quick unlock. Failures count per user (device guessing). */
function quickUnlockUser(userId, deviceId) {
  if (recentFailures('unlock', userId, A.unlockWindowMs) >= A.maxUnlockFailures)
    throw new AppError(429, 'unlock_paused', 'Too many unlock attempts. Sign in with your password.');
  const user = validDeviceId(deviceId) && one('SELECT * FROM users WHERE id = ?', userId);
  if (!user || !deviceRow(userId, deviceId) || !remembered(userId, deviceId)) {
    recordFailure('unlock', userId);
    throw new AppError(401, 'device_not_trusted', 'Sign in with your password on this device first.');
  }
  assertUsable(user);
  assertNotLocked(user);
  return user;
}

// ----- login -------------------------------------------------------------------------
function findUser(identifier) {
  const v = String(identifier || '').trim().toLowerCase();
  if (v.includes('@')) return one('SELECT * FROM users WHERE email = ?', v);
  const d = v.replace(/[^\d]/g, '');
  const mobile = d.startsWith('09') ? '+63' + d.slice(1) : d.startsWith('63') ? '+' + d : '+' + d;
  return one('SELECT * FROM users WHERE mobile = ?', mobile);
}
/** Normalized form of what was typed (used for counters and replies that must not depend on
 *  whether the account exists). */
function typedIdentifier(identifier) {
  const v = String(identifier || '').trim().toLowerCase().slice(0, 120);
  if (v.includes('@')) return { key: 'email:' + v };
  const d = v.replace(/[^\d]/g, '');
  const mobile = d.startsWith('09') ? '+63' + d.slice(1) : d.startsWith('63') ? '+' + d : '+' + d;
  return { key: 'mobile:' + mobile, mobile: /^\+639\d{9}$/.test(mobile) ? mobile : null };
}

function assertNotLocked(user) {
  if (user.locked_until && now() < user.locked_until) {
    const mins = Math.ceil((user.locked_until - now()) / 60e3);
    throw new AppError(423, 'account_locked', `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'} or recover your account.`);
  }
}

export function login({ identifier, password, deviceId, deviceName, ip }) {
  assertDeviceId(deviceId);
  const user = findUser(identifier);
  // Same error for unknown user and wrong password (no account enumeration).
  const fail = () => new AppError(401, 'invalid_credentials', 'The mobile number, email or password is incorrect.');
  if (!user) { verifySecret('x', 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='); throw fail(); }
  assertNotLocked(user);
  if (!verifySecret(password, user.password_hash)) {
    const n = user.failed_logins + 1;
    const lock = n >= A.maxLoginFailures;
    update('users', user.id, { failed_logins: lock ? 0 : n, locked_until: lock ? now() + A.loginLockMs : null });
    audit('user', user.id, 'auth.login_failed', { ip });
    if (lock) {
      notify(user.id, 'security', 'Account temporarily locked', 'We locked sign-in for 15 minutes after several wrong passwords. If this was not you, recover your account.');
      throw new AppError(423, 'account_locked', 'Too many failed attempts. Sign-in is locked for 15 minutes.');
    }
    throw fail();
  }
  update('users', user.id, { failed_logins: 0, locked_until: null });
  assertUsable(user);
  // New device -> one-time code to the registered mobile before a session is issued.
  if (!deviceRow(user.id, deviceId)) {
    const otp = issueOtp({ userId: user.id, channel: 'sms', destination: user.mobile, purpose: 'login_device:' + deviceId });
    audit('user', user.id, 'auth.login_new_device_challenge', { ip, details: { deviceName } });
    return { otpRequired: true, ...otp };
  }
  return finishLogin(user, { deviceId, deviceName, ip });
}

export function verifyNewDevice({ challengeId, code, deviceId, deviceName, ip }) {
  assertDeviceId(deviceId);
  const ch = verifyOtp(challengeId, code, 'login_device:');
  if (ch.purpose !== 'login_device:' + deviceId) throw bad('otp_invalid', 'This code was issued for a different device.');
  const user = one('SELECT * FROM users WHERE id = ?', ch.user_id);
  assertUsable(user);
  trustDevice(user.id, deviceId, deviceName);
  notify(user.id, 'security', 'New device signed in', `${deviceName || 'A new device'} was added to your trusted devices. If this was not you, revoke it in Security settings.`);
  return finishLogin(user, { deviceId, deviceName, ip });
}

function finishLogin(user, device) {
  run('UPDATE trusted_devices SET last_seen_at = ? WHERE user_id = ? AND device_id = ?', now(), user.id, device.deviceId);
  const tokens = createSession(user, device);
  audit('user', user.id, 'auth.login', { ip: device.ip, details: { deviceName: device.deviceName } });
  return { ...tokens, user: publicUser(user) };
}

/** Quick unlock on a remembered trusted device with the 6-digit banking PIN. */
export function pinUnlock({ userId, deviceId, deviceName, pin, ip }) {
  const user = quickUnlockUser(userId, deviceId);
  try { checkPinOrThrow(user, pin); }
  catch (e) { if (e.code === 'wrong_pin') recordFailure('unlock', userId); throw e; }
  return finishLogin(user, { deviceId, deviceName, ip });
}

// ----- PIN ---------------------------------------------------------------------------------------
export function checkPinOrThrow(user, pin) {
  if (!user.pin_hash) throw bad('pin_not_set', 'Create your banking PIN first.');
  if (user.pin_locked_until && now() < user.pin_locked_until) throw new AppError(423, 'pin_locked', 'Your PIN is locked after too many wrong attempts. Try again later or reset it.');
  if (!verifyPin(String(pin || ''), user.pin_hash)) {
    const n = user.failed_pins + 1;
    const lock = n >= A.maxPinFailures;
    update('users', user.id, { failed_pins: lock ? 0 : n, pin_locked_until: lock ? now() + A.pinLockMs : null });
    audit('user', user.id, 'auth.pin_failed');
    if (lock) {
      notify(user.id, 'security', 'PIN locked', 'Your banking PIN was locked for 30 minutes after too many wrong attempts.');
      throw new AppError(423, 'pin_locked', 'Too many wrong PINs. Your PIN is locked for 30 minutes.');
    }
    const left = A.maxPinFailures - n;
    throw new AppError(401, 'wrong_pin', `Wrong PIN. ${left} attempt${left === 1 ? '' : 's'} left.`, { attemptsLeft: left });
  }
  if (user.failed_pins) update('users', user.id, { failed_pins: 0, pin_locked_until: null });
}

// biometric: device-bound secret; client proves possession by HMAC over a one-time challenge
const challenges = new Map();
export function biometricEnable(user, deviceId) {
  const dev = deviceRow(user.id, deviceId);
  if (!dev) throw bad('device_not_trusted', 'This device is not trusted.');
  const secret = token(32);
  update('trusted_devices', dev.id, { biometric_key_hash: encrypt(secret) });
  audit('user', user.id, 'security.biometric_enabled', { details: { deviceId } });
  return { deviceSecret: secret };
}
export function biometricDisable(user, deviceId) {
  const dev = deviceRow(user.id, deviceId);
  if (dev) update('trusted_devices', dev.id, { biometric_key_hash: null });
}
export function biometricChallenge(userId, deviceId) {
  assertDeviceId(deviceId);
  // Unauthenticated endpoint: keep the map bounded even under a flood (entries live 60 s).
  if (challenges.size > 10_000) purgeExpired(challenges);
  if (challenges.size > 10_000) throw new AppError(429, 'rate_limited', 'Too many requests. Please wait a moment and try again.');
  const c = token(24);
  challenges.set(c, { userId, deviceId, exp: now() + 60e3 });
  return { challenge: c };
}
export function biometricVerify(userId, { deviceId, challenge, signature }) {
  const c = challenges.get(challenge);
  challenges.delete(challenge);                                    // single use (replay protection)
  if (!c || c.exp < now() || c.userId !== userId || c.deviceId !== deviceId) throw new AppError(401, 'biometric_failed', 'Biometric check expired. Try again or use your PIN.');
  const dev = deviceRow(userId, deviceId);
  if (!dev?.biometric_key_hash) throw new AppError(401, 'biometric_not_enabled', 'Biometrics are not set up on this device.');
  if (!sameText(hmac(decrypt(dev.biometric_key_hash), challenge), signature)) throw new AppError(401, 'biometric_failed', 'Biometric check failed. Use your PIN.');
}
export function biometricUnlock({ userId, deviceId, deviceName, challenge, signature, ip }) {
  const user = quickUnlockUser(userId, deviceId);
  try { biometricVerify(userId, { deviceId, challenge, signature }); }
  catch (e) { recordFailure('unlock', userId); throw e; }
  return finishLogin(user, { deviceId, deviceName, ip });
}

/** Authorize a sensitive action with PIN or biometric proof supplied in the request body. Proof is
 *  needed on every request: there is no "recently authorized" window (audit L40, step-up removed). */
export function authorize(ctx, body) {
  if (body.pin !== undefined) checkPinOrThrow(ctx.user, body.pin);
  else if (body.biometric) biometricVerify(ctx.user.id, { deviceId: ctx.session.device_id, ...body.biometric });
  else throw new AppError(401, 'authorization_required', 'Confirm with your PIN or biometrics.');
  ctx.user = one('SELECT * FROM users WHERE id = ?', ctx.user.id);
}

// ----- password reset / recovery ---------------------------------------------------------
const resetGrants = new Map();

/**
 * Same reply for known and unknown accounts (audit M30): an unknown identifier gets a decoy
 * challenge, so expiresAt, the 30-s resend cooldown, wrong-code replies and the 24-h pause all
 * behave identically. The masked destination comes only from what was typed. (Sandbox mode still
 * echoes the code for real accounts, see P1.)
 */
// The 30-s resend cooldown for forgot password is counted on what was typed (mobile or email), for
// real and unknown accounts alike. Counted on the SMS destination, "email right after mobile" hit the
// cooldown only when both belong to the same account, which linked a mobile to an email (audit NS3).
export function forgotStart(identifier) {
  const user = findUser(identifier);
  const typed = typedIdentifier(identifier);
  const otp = user
    ? issueOtp({ userId: user.id, channel: 'sms', destination: user.mobile, purpose: 'reset_password', cooldownKey: typed.key })
    : issueOtp({ userId: null, channel: 'sms', destination: 'unknown:' + typed.key, purpose: 'reset_password', deliver: false, cooldownKey: typed.key });
  return { ...otp, destinationMasked: typed.mobile ? maskMobile(typed.mobile) : 'your registered mobile number' };
}

/** The SMS code alone is not enough (SIM swap, audit M31): the birth date on file must match too.
 *  A customer who has not entered a birth date yet (still in the first onboarding steps, no money
 *  in the bank) can reset with the code alone. */
function birthDateMatches(userId, birthDate) {
  const p = one('SELECT birth_date FROM customer_profiles WHERE user_id = ?', userId);
  if (!p?.birth_date) return one('SELECT status FROM users WHERE id = ?', userId)?.status === 'onboarding';
  return typeof birthDate === 'string' && sameText(p.birth_date, birthDate.trim());
}
export function forgotVerify(challengeId, code, birthDate) {
  const ch = verifyOtp(challengeId, code, 'reset_password', { label: 'code or birth date', also: c => birthDateMatches(c.user_id, birthDate) });
  const grant = token(24);
  resetGrants.set(sha256(grant), { userId: ch.user_id, exp: now() + 10 * 60e3 });
  return { resetToken: grant };
}
export function resetPassword(resetToken, password) {
  const g = resetGrants.get(sha256(String(resetToken || '')));
  resetGrants.delete(sha256(String(resetToken || '')));
  if (!g || g.exp < now()) throw bad('reset_expired', 'This reset link expired. Start again.');
  update('users', g.userId, { password_hash: hashSecret(password), failed_logins: 0, locked_until: null });
  revokeAllSessions(g.userId, 'password_reset');
  audit('user', g.userId, 'auth.password_reset');
  notify(g.userId, 'security', 'Password changed', 'Your password was reset and you were signed out on all devices.');
}

/**
 * Account recovery: identity re-proof (birth date + last 4 of the ID number, both required) then an
 * email OTP. Wrong details are counted per account (or per typed identifier when there is no
 * account, so the reply is the same either way) and pause recovery for 24 hours (audit H4).
 */
export function recoveryStart({ identifier, birthDate, idLast4 }) {
  const user = findUser(identifier);
  const subject = user ? user.id : typedIdentifier(identifier).key;
  if (recentFailures('recovery', subject, A.recoveryWindowMs) >= A.maxRecoveryFailures)
    throw new AppError(429, 'recovery_paused', 'Too many attempts. For your security, account recovery is paused for 24 hours. Contact support if you need help sooner.');
  const last4 = String(idLast4 || '').trim().toUpperCase();
  const p = user && one('SELECT birth_date FROM customer_profiles WHERE user_id = ?', user.id);
  const k = user && one('SELECT id_number_masked FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', user.id);
  const onFile = String(k?.id_number_masked || '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
  const ok = !!user && /^[A-Z0-9]{4}$/.test(last4) && onFile.length === 4 && sameText(onFile, last4)
    && !!p?.birth_date && typeof birthDate === 'string' && sameText(p.birth_date, birthDate);
  if (!ok) {
    recordFailure('recovery', subject);
    if (user) {
      audit('user', user.id, 'auth.recovery_failed');
      if (recentFailures('recovery', subject, A.recoveryWindowMs) >= A.maxRecoveryFailures)
        notify(user.id, 'security', 'Account recovery paused', 'Several account recovery attempts with wrong details were made, so recovery is paused for 24 hours. If this was not you, contact support.');
    }
    throw bad('recovery_mismatch', 'Those details do not match our records.');
  }
  return issueOtp({ userId: user.id, channel: 'email', destination: user.email, purpose: 'recovery' });
}
export function recoveryVerify(challengeId, code) {
  const ch = verifyOtp(challengeId, code, 'recovery');
  // Recovery replaces the password, so only the password lockout is lifted. The PIN lockout stays:
  // recovery must not become a way to get more PIN guesses.
  update('users', ch.user_id, { failed_logins: 0, locked_until: null });
  clearFailures('recovery', ch.user_id);
  run('UPDATE trusted_devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now(), ch.user_id);
  revokeAllSessions(ch.user_id, 'recovery');
  audit('user', ch.user_id, 'auth.recovery');
  const grant = token(24);
  resetGrants.set(sha256(grant), { userId: ch.user_id, exp: now() + 10 * 60e3 });
  return { resetToken: grant };
}

// In-memory one-time values expire on their own; drop them so the maps cannot grow forever.
export function purgeExpired(map, t = now()) { for (const [k, v] of map) if (v.exp < t) map.delete(k); }
setInterval(() => { purgeExpired(challenges); purgeExpired(resetGrants); }, 60e3).unref();

// ----- abandoned sign-ups (audit P6) ---------------------------------------------------------------
// Registering creates the user row before the mobile / email is verified. So that nobody can reserve
// someone else's number or email for good, a sign-up that never verified either contact and never
// held money is (a) taken over by a new registration for the same mobile / email once it is older
// than config.onboarding.takeoverAfterMs, and (b) deleted by a job after abandonedPurgeMs.
const ABANDONED = `status = 'onboarding' AND mobile_verified = 0 AND email_verified = 0 AND created_at < ?
  AND NOT EXISTS (SELECT 1 FROM bank_accounts b WHERE b.user_id = users.id)
  AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.user_id = users.id)`;
/** Deletes the user (and rows that only belong to it) when it is an abandoned sign-up older than
 *  olderThanMs. Returns true when it was removed. */
export function removeIfAbandoned(userId, olderThanMs) {
  return tx(() => {
    if (!one(`SELECT id FROM users WHERE id = ? AND ${ABANDONED}`, userId, now() - olderThanMs)) return false;
    cascadeDelete('users', 'id = ?', [userId]);
    audit('system', null, 'auth.abandoned_signup_removed', { targetType: 'user', targetId: userId });
    return true;
  });
}
/** Job: removes sign-ups that verified nothing for config.onboarding.abandonedPurgeMs (24 h). */
export function purgeAbandonedSignups(t = now()) {
  let n = 0;
  for (const u of all(`SELECT id FROM users WHERE ${ABANDONED} LIMIT 200`, t - config.onboarding.abandonedPurgeMs)) if (removeIfAbandoned(u.id, config.onboarding.abandonedPurgeMs)) n++;
  return n;
}

export function publicUser(u) {
  const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', u.id) || {};
  return {
    id: u.id, email: u.email, mobile: u.mobile, status: u.status, onboardingStep: u.onboarding_step,
    firstName: p.first_name || null, lastName: p.last_name || null, hasPin: !!u.pin_hash,
    mobileVerified: !!u.mobile_verified, emailVerified: !!u.email_verified
  };
}
