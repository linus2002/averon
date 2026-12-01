// Small shared helpers: ids, money (integer minor units), errors, security primitives.
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import { config } from '../config.js';

export const now = () => Date.now();
export const id = (prefix = '') => prefix + randomBytes(10).toString('hex');
export const token = (n = 32) => randomBytes(n).toString('base64url');
export const sha256 = s => createHash('sha256').update(String(s)).digest('hex');
export const hmac = (key, s) => createHmac('sha256', key).update(String(s)).digest('hex');

/** Human readable, unique transaction reference, e.g. LX2611300A7F3C9D */
export function reference(prefix = 'LX') {
  const d = new Date();
  const ymd = String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  return prefix + ymd + randomBytes(4).toString('hex').toUpperCase();
}

// ----- money -------------------------------------------------------------------------
/** Parse pesos ("1,234.5" or the JSON number 1234.5) into integer centavos without floating point
 *  drift. A number means pesos exactly like a string does (500 === "500" === ₱500.00); integer
 *  centavos only ever travel in fields ending in `Minor`. */
export function toMinor(input) {
  if (typeof input === 'number' && !Number.isFinite(input)) throw new AppError(422, 'invalid_amount', 'Enter a valid amount.');
  // String(12.5) is "12.5"; values with more than 2 decimals (0.1 + 0.2), negatives and
  // exponent forms (1e21) fail the pattern below.
  const s = String(input ?? '').replace(/[,\s₱]/g, '').replace(/^PHP/i, '');
  if (!/^\d{1,11}(\.\d{1,2})?$/.test(s)) throw new AppError(422, 'invalid_amount', 'Enter a valid amount.');
  const [w, f = ''] = s.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}
/** Amount from a JSON body: integer centavos in "amountMinor", or pesos in "amount" (string or number). */
export function amountFrom(body) {
  if (body.amountMinor !== undefined) {
    if (!Number.isSafeInteger(body.amountMinor) || body.amountMinor <= 0) throw new AppError(422, 'invalid_amount', 'Enter a valid amount.');
    return body.amountMinor;
  }
  const v = toMinor(body.amount);
  if (v <= 0) throw new AppError(422, 'invalid_amount', 'Enter an amount above 0.');
  return v;
}
export const fmt = m => (m < 0 ? '-' : '') + '₱' + (Math.abs(m) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ----- errors ------------------------------------------------------------------------
export class AppError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
export const bad = (code, msg, extra) => new AppError(422, code, msg, extra);
export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found.`);
export const forbidden = (msg = 'You do not have access to this resource.') => new AppError(403, 'forbidden', msg);

// ----- hashing -----------------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashSecret(secret, pepper = '') {
  const salt = randomBytes(16);
  const dk = scryptSync(String(secret) + pepper, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${dk.toString('base64')}`;
}
export function verifySecret(secret, stored, pepper = '') {
  if (!stored) return false;
  const [, saltB64, dkB64] = stored.split('$');
  const dk = scryptSync(String(secret) + pepper, Buffer.from(saltB64, 'base64'), 32, SCRYPT);
  const want = Buffer.from(dkB64, 'base64');
  return want.length === dk.length && timingSafeEqual(want, dk);
}
export const hashPin = pin => hashSecret(pin, config.secrets.pinPepper);
export const verifyPin = (pin, stored) => verifySecret(pin, stored, config.secrets.pinPepper);
export const otpCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

// ----- field encryption (card data at rest) -------------------------------------------
const key = () => Buffer.from(config.secrets.cardKey, 'hex');
export function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}
export function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map(s => Buffer.from(s, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ----- masking & validation -----------------------------------------------------------
export const maskAcct = n => n ? '•••• ' + String(n).slice(-4) : '';
export const maskEmail = e => e.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '•'.repeat(Math.min(6, b.length)) + c);
export const maskMobile = m => m.replace(/^(\+63)?(\d*)(\d{4})$/, (_, p = '', mid, last) => (p || '') + ' ••• ••• ' + last);
export function normMobile(m) {
  const d = String(m || '').replace(/[^\d+]/g, '');
  if (/^09\d{9}$/.test(d)) return '+63' + d.slice(1);
  if (/^\+639\d{9}$/.test(d)) return d;
  if (/^639\d{9}$/.test(d)) return '+' + d;
  throw bad('invalid_mobile', 'Enter a valid Philippine mobile number (09XX XXX XXXX).');
}
export function normEmail(e) {
  const v = String(e || '').trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(v) || v.length > 254) throw bad('invalid_email', 'Enter a valid email address.');
  return v;
}
export function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 10 || !/[a-z]/i.test(p) || !/\d/.test(p)) throw bad('weak_password', 'Use at least 10 characters with letters and numbers.');
  if (p.length > 128) throw bad('weak_password', 'Password is too long.');
}
export function checkPin(pin) {
  if (!/^\d{6}$/.test(String(pin || ''))) throw bad('invalid_pin', 'Your PIN must be 6 digits.');
  if (/^(\d)\1{5}$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw bad('weak_pin', 'Avoid repeated or sequential digits.');
}
export const str = (v, max = 120) => {
  if (v === undefined || v === null) return '';
  return String(v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
};
export const luhnOk = n => { let s = 0; [...n].reverse().forEach((c, i) => { let d = +c; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; }); return s % 10 === 0; };
export function luhnComplete(prefix, len = 16) {
  let n = prefix; while (n.length < len - 1) n += randomInt(0, 10);
  for (let c = 0; c < 10; c++) if (luhnOk(n + c)) return n + c;
}
export const startOfDay = (t = now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Schedules run on the bank's calendar (Asia/Manila, UTC+8, no daylight saving), whatever the
 *  server's time zone (audit L37). manilaDay(t) is the day of the month there. */
export const MANILA_MS = 8 * 3600e3;
export const manilaDay = t => new Date(+t + MANILA_MS).getUTCDate();
export const ymd = (t = now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
