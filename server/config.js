// Central configuration. Every value can be overridden through environment variables.
// The mode is never guessed (audit P1): APP_MODE=sandbox|production, or the --sandbox flag that the
// npm scripts pass. Without either the server refuses to start. Secrets are never hard-coded: in
// sandbox mode a random dev secret file is generated under data/ (git-ignored); in production every
// secret must come from the environment and a missing one stops the start.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const DATA_DIR = env.DATA_DIR || join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

function devSecrets() {
  const f = join(DATA_DIR, 'dev-secrets.json');
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const s = { pinPepper: randomBytes(32).toString('hex'), cardKey: randomBytes(32).toString('hex'), tokenKey: randomBytes(32).toString('hex') };
  writeFileSync(f, JSON.stringify(s, null, 2), { mode: 0o600 });
  return s;
}

/** Resolves the run mode from the environment and command line. Throws when it is missing, unknown
 *  or contradictory, so a server can never fall into sandbox mode by accident. */
export function staffPassword(v) {
  const p = String(v ?? '').trim();
  if (!p) return null;
  if (p.length < 12) throw new Error('SANDBOX_STAFF_PASSWORD must be at least 12 characters.');
  return p;
}

export function resolveMode(e = env, argv = process.argv) {
  const flag = argv.includes('--sandbox') ? 'sandbox' : argv.includes('--production') ? 'production' : null;
  const fromEnv = e.APP_MODE ? String(e.APP_MODE).trim().toLowerCase() : null;
  if (fromEnv && !['sandbox', 'production'].includes(fromEnv)) throw new Error(`APP_MODE must be "sandbox" or "production" (got "${e.APP_MODE}").`);
  if (fromEnv && flag && fromEnv !== flag) throw new Error(`APP_MODE=${fromEnv} contradicts the --${flag} flag.`);
  const m = fromEnv || flag;
  if (!m) throw new Error('Run mode not set. Use "npm start" / "npm run dev" (sandbox), or set APP_MODE=sandbox or APP_MODE=production. See README.md.');
  return m;
}
/** Production secrets: required from the environment and long enough to be random keys. */
export function requireSecret(name, value, m) {
  if (!value) throw new Error(`Missing required secret ${name}. In production mode every secret comes from the environment (see docs/SECURITY.md).`);
  if (m === 'production' && String(value).length < 32) throw new Error(`Secret ${name} is too short: use at least 32 random characters (e.g. 64 hex digits).`);
  return value;
}
/** Origins of the Android app (Capacitor WebView: androidScheme http or https, iOS capacitor://).
 *  Allowed by default in sandbox mode only. */
export const APP_ORIGINS = ['http://localhost', 'https://localhost', 'capacitor://localhost'];
/** Cross-origin callers allowed to use the customer API (CORS). ALLOWED_ORIGINS (comma list) wins
 *  when set, also when empty ("" = same origin only); otherwise the app origins in sandbox mode and
 *  none in production. A wildcard is never accepted: only exact scheme://host[:port] origins. */
export function allowedOrigins(value, m) {
  if (value === undefined) return m === 'sandbox' ? [...APP_ORIGINS] : [];
  return [...new Set(String(value).split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase())
    .filter(s => /^[a-z][a-z0-9+.-]*:\/\/[^/*\s,]+$/.test(s)))];
}
const fail = e => { console.error(`[config] ${e.message}`); process.exit(1); };
let mode;
try { mode = resolveMode(); } catch (e) { fail(e); }
// The dev-secrets file exists only in sandbox mode; production never reads or writes it.
const dev = mode === 'sandbox' ? devSecrets() : {};
const secret = (name, devVal) => { try { return requireSecret(name, env[name] || devVal, mode); } catch (e) { fail(e); } };

export const config = {
  mode,                                   // 'sandbox' | 'production'
  sandbox: mode === 'sandbox',
  brandName: env.BRAND_NAME || 'Averon', // bank brand, written as in the logo
  port: +(env.PORT || 4300),
  version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version, // shown in the app (Profile)
  // Behind a reverse proxy / load balancer, set TRUST_PROXY=1 so rate limits key on the client
  // address from X-Forwarded-For (first entry) instead of the proxy's socket address. Off by default:
  // without a proxy that overwrites the header, clients could choose their own address (audit P4).
  trustProxy: ['1', 'true', 'yes'].includes(String(env.TRUST_PROXY || '').toLowerCase()),
  // CORS for the Android app, whose page is served from the APK (http://localhost), not from here.
  // No cookies are used (bearer tokens), so no credentials are allowed either.
  allowedOrigins: allowedOrigins(env.ALLOWED_ORIGINS, mode),
  // Sandbox staff password. A sandbox reachable from the internet (hosted test server) must not use
  // the published demo password for the back office: set SANDBOX_STAFF_PASSWORD (12+ characters)
  // before the first start, and the demo staff accounts are created with it instead.
  staffPassword: staffPassword(env.SANDBOX_STAFF_PASSWORD),
  dbFile: env.DB_FILE || join(DATA_DIR, 'bank.sqlite'),
  currency: 'PHP',
  secrets: {
    pinPepper: secret('PIN_PEPPER', dev.pinPepper),
    cardKey: secret('CARD_DATA_KEY', dev.cardKey),     // AES-256-GCM key for card PAN/CVV at rest
    tokenKey: secret('TOKEN_KEY', dev.tokenKey)
  },
  session: {
    accessTtlMs: 15 * 60e3,       // access token lifetime
    idleTimeoutMs: 10 * 60e3,     // inactivity timeout
    refreshTtlMs: 7 * 24 * 3600e3  // also how long a device stays "remembered" for PIN / biometric quick unlock
  },
  auth: {
    maxLoginFailures: 5, loginLockMs: 15 * 60e3,
    maxPinFailures: 5, pinLockMs: 30 * 60e3,
    otpTtlMs: 5 * 60e3, otpMaxAttempts: 5, otpResendMs: 30e3,
    // Per account across all codes (a new code every 30 s must not mean 5 more guesses each time).
    otpMaxWrongPerWindow: 10, otpWindowMs: 24 * 3600e3,
    maxRecoveryFailures: 5, recoveryWindowMs: 24 * 3600e3,
    maxUnlockFailures: 10, unlockWindowMs: 15 * 60e3,
    maxCardActivationFailures: 5, cardActivationWindowMs: 24 * 3600e3
  },
  // Default fees in centavos (PHP minor units). Admins change these via maker-checker.
  fees: { lux: 0, own: 0, instapay: 1500, pesonet: 1000, qr: 0, cash_in_bank: 0, cash_in_otc: 1500, cash_out_bank: 1500, cash_out_otc: 2000 },
  // Default limits per channel (centavos). Users may lower them; raising needs review.
  limits: {
    lux:      { perTxn: 10_000_000, daily: 50_000_000 },
    instapay: { perTxn: 5_000_000,  daily: 10_000_000 },   // InstaPay per-txn cap PHP 50,000
    pesonet:  { perTxn: 50_000_000, daily: 100_000_000 },
    bills:    { perTxn: 10_000_000, daily: 20_000_000 },
    qr:       { perTxn: 5_000_000,  daily: 10_000_000 },
    cash_out: { perTxn: 5_000_000,  daily: 10_000_000 },
    card:     { perTxn: 5_000_000,  daily: 10_000_000 },
    cash_in:  { perTxn: 10_000_000, daily: 20_000_000 }    // pulls from a linked bank (money in, but a stolen session must not drain the linked account)
  },
  risk: {
    reviewAmount: 5_000_000,          // >= PHP 50,000 to a beneficiary added < 24h ago -> manual review
    newBeneficiaryWindowMs: 24 * 3600e3,
    velocityCount: 6, velocityWindowMs: 10 * 60e3,
    abnormalMultiplier: 4, abnormalFloor: 2_000_000,
    duplicateWindowMs: 2 * 60e3,
    newDeviceWindowMs: 3600e3, newDeviceAmount: 2_000_000,
    watchlist: ['juan dela cruz sanctioned', 'blocked recipient']   // sandbox sanctions list
  },
  savings: { rateBps: 325, withholdingTaxBps: 2000 }, // 3.25% p.a., 20% final tax on interest (PH)
  // Time deposits: rate per term (months -> basis points p.a.), interest paid at maturity, 20% final tax.
  // Rewards: points per ₱100 spent on eligible payments; each point is worth `pointValueMinor` as cashback.
  rewards: { earnTypes: ['card_purchase', 'qr_payment', 'bill_payment', 'mobile_load'], pointsPer100: 1, pointValueMinor: 10, minRedeem: 100, welcomeBonus: 100 },
  timeDeposits: { minMinor: 500_000, maxMinor: 500_000_000, terms: { 1: 350, 3: 400, 6: 450, 12: 525 } },
  // Sign-ups that verified neither mobile nor email (audit P6): a new registration for the same
  // contact may take the row over after 30 min; the cleanup job deletes them after 24 h.
  onboarding: { takeoverAfterMs: 30 * 60e3, abandonedPurgeMs: 24 * 3600e3 },
  jobs: { intervalMs: 5_000 }
};
