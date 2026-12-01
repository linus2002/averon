# Security architecture

Implemented in this codebase (sandbox). An independent security assessment is still required.

| Control | Implementation |
|---|---|
| Password storage | scrypt (N=16384, r=8, p=1, 16-byte salt); never stored or logged in plaintext |
| Banking PIN | scrypt + server-side pepper (`PIN_PEPPER`); weak PINs (repeated / sequential) refused |
| Card data at rest | PAN and CVV encrypted with AES-256-GCM (`CARD_DATA_KEY`); only last 4 in clear; reveal needs PIN step-up, is rate-limited (5/min), audited, shown 30 s, never stored client-side |
| Sessions | Opaque random tokens stored as SHA-256 hashes; 15-min access tokens, 10-min idle timeout, 7-day refresh; refresh rotation with reuse detection (revokes the session family); client idle lock (also when the app returns from the background) ends the server session and clears in-memory flow state, cached data and the profile |
| Account status | A customer `locked` or `closed` by the bank cannot sign in, unlock (PIN or biometrics) or refresh, and existing sessions stop working; the status is only revealed after the correct password |
| Device trust | Every sign-in, registration and unlock needs a well-formed device id (16–80 of `A-Z a-z 0-9 _ -`, a random id per install); new devices require an SMS OTP before a session is issued; customers can revoke devices and sessions |
| Quick unlock | PIN or biometric unlock only on a trusted device that was signed in for that customer within the last 7 days and whose latest session was not ended for a security reason (password reset, recovery, device or session removed, token reuse); signing out or the idle lock keep the device remembered. 10 failed unlocks per customer in 15 min pause quick unlock (password needed) |
| Biometrics | Device-bound secret released after the platform biometric check, HMAC over a single-use server challenge (replay-safe), compared in constant time. **Web sandbox simulates the biometric prompt**; the secret is imported once as a non-extractable WebCrypto HMAC key kept in IndexedDB (raw secret never stored; older local-storage copies are migrated and deleted; no IndexedDB = biometrics off). Native builds must store it in Keychain / Android Keystore behind LocalAuthentication / BiometricPrompt |
| OTP | 6 digits, hashed, 5-min expiry, 5 attempts per code, at most 10 wrong codes per account in any 24 h across all codes (then codes are paused, whatever the IP), 30-s resend cooldown, single use; codes echoed to the UI only in sandbox mode |
| Password reset | SMS code **and** the birth date on file (checked together; a wrong birth date counts as a wrong code); only a customer who has not entered a birth date yet (early onboarding, no money) resets with the code alone. Unknown numbers get the same replies (decoy code, same expiry, cooldown and errors). The 30-s resend wait is counted per typed mobile / email, for real and unknown accounts alike, so asking by email right after asking by mobile cannot show that both belong to one account |
| Account recovery | Birth date + last 4 of the ID number (both required) then an email code; 5 misses per account (or per typed identifier for unknown ones) in 24 h pause recovery; success lifts the password lockout only, never the PIN lockout |
| Lockouts | 5 wrong passwords → 15-min login lock; 5 wrong PINs → 30-min PIN lock; security notifications |
| Step-up authorization | PIN or biometric proof in the request itself (no "recently authorized" window) for every money movement, pulling money from a linked bank (with a daily cash-in limit), saving a recipient, turning on auto-save, card reveal/freeze/PIN/replace/activation, turning a card control on or raising the card limit (turning off / lowering stays PIN-free), limits change, contact change, account closure, linking a bank |
| Card activation | Full 16-digit card number printed on the card (not shown in the app before activation) + banking PIN + new card PIN; 5 wrong numbers per card in 24 h pause activation |
| Authorization | Ownership checked on every account / card / goal / transaction / schedule; status gates (onboarding vs active); admin RBAC (viewer < maker < checker < superadmin) |
| Maker-checker | Account restrictions, reversals, refunds, fee and limit changes require a different checker (four-eyes); admins cannot edit balances |
| Replay / duplicates | Idempotency keys (unique per customer), single-use quotes with 5-min expiry, duplicate-payment detection |
| Input validation | Server validates every field (amount format and range in integer centavos, PH mobile, email, IDs, references, postal codes); body size capped (2.5 MB); strings stripped of control chars and angle brackets |
| Rate limiting | Per IP+user windows on auth, OTP, money, reveal, tickets, admin login, customer lookups (10/min; request lookups find main accounts only). Per-account counters (OTP, recovery, unlock, card activation) are stored in the database and independent of IP. The IP is the socket address; with `TRUST_PROXY=1` (only behind a proxy that sets `X-Forwarded-For` itself) it is the first `X-Forwarded-For` address. Off by default, because a client could otherwise choose its own address |
| Fraud monitoring | Risk engine rules with review queue (funds held) and rejections; risk events stored. ≥ ₱50,000 to a beneficiary saved < 24 h ago, or to a typed-in recipient the customer never paid, goes to review |
| Audit logging | Append-only `audit_logs` (DB triggers block update/delete); scrubber redacts keys like pin, password, otp, code, cvv, pan, token, secret |
| Secure errors | Customer-safe messages; stack traces only in server logs, never request bodies |
| Transport & headers | CSP (`script-src 'self'` only; Google Fonts for styles/fonts), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Cache-Control: no-store` on API; TLS + HSTS must be added at the edge |
| Third-party code | QR libraries (jsQR 1.4.0, qrcode-generator 1.4.4) are self-hosted in `public/vendor/` with source URL, version and SHA-256 in each file header (checked by a test); no CDN may run scripts |
| Downloads | Statement downloads use single-use 60-s tokens so bearer tokens never appear in URLs |
| Run mode | Never guessed: `APP_MODE=sandbox|production` or the `--sandbox` flag the npm scripts pass; without it the server refuses to start. Production: no OTP codes in replies, no demo customers / staff / seeding, no `/api/sandbox/*` routes, no dev-secrets file |
| Secrets | From environment; sandbox generates random dev secrets into `data/dev-secrets.json` (git-ignored); production refuses to start when `PIN_PEPPER`, `CARD_DATA_KEY` or `TOKEN_KEY` is missing or shorter than 32 characters. The first production superadmin comes from `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_PASSWORD` (only while there are no staff) |
| Exports | Statement CSV cells that start with `= + - @`, tab or CR get a leading apostrophe (spreadsheet formula injection); plain numbers stay numbers. The printable statement's only script (print button) runs under a per-response CSP nonce; there is no `'unsafe-inline'` script anywhere |
| Sign-up squatting | A registration creates the user before its contacts are verified; one that verified neither the mobile nor the email can be taken over by a new sign-up for the same contact after 30 min and is deleted after 24 h (only when it never had accounts or transactions) |
| Staff notes | The internal reason for an account status change stays in the approval and audit log; customers see only an optional "message to the customer" or a fixed text per status |
| Data minimization | ID number stored only as hash + last 4; ID and selfie images passed to the e-KYC adapter and not retained by this sandbox |

OWASP MASVS/ASVS items still open: certificate pinning and jailbreak/root detection (native shell), secure
enclave key storage, server-side TLS, WAF, dependency/supply-chain scanning (no deps today), penetration test,
privacy impact assessment under RA 10173.
