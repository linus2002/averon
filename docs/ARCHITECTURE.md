# System architecture

No technology stack existed in the project, so the build uses what ships with Node.js 22.13+ (no npm
dependencies): `node:http`, `node:crypto` and the built-in `node:sqlite`. The front end is a dependency-free
ES-module single-page app that renders the LUX kit markup. For production the same layers map to e.g.
PostgreSQL + a native shell (Capacitor / React Native WebView or a native rewrite using the kit tokens).

## Layers
| Layer | Where |
|---|---|
| Mobile presentation | `public/index.html`, `public/kit/*` (verbatim kit), `public/js/screens/*` |
| Navigation | `public/js/app.js` hash router, access control per route, back stack |
| App state | `S` in `app.js` (session user, flow drafts, caches); tokens in session storage |
| API client | `public/js/api.js` (refresh rotation, idempotency keys, offline errors) |
| HTTP / API gateway | `server/index.js`, `server/lib/http.js` (routing, JSON limits, security headers, rate limits, static) |
| Authentication services | `server/engines/auth.js` |
| Business logic & banking engines | `server/engines/*` |
| Data persistence | `server/db/schema.sql`, `server/db/index.js` (`tx()` atomic units, savepoints) |
| External integrations | `server/adapters/sandbox.js` (InstaPay, PESONet, QR Ph, billers, e-KYC, SMS, email, push) |
| Security services | hashing, AES-256-GCM field encryption, masking (`server/lib/util.js`), audit scrubber |
| Background processing | `server/jobs.js` (settlement polling, KYC callbacks, schedules, reminders, interest, reconciliation) |
| Logging & monitoring | structured JSON logs (`audit.js:log`), slow-request warnings, `audit_logs`, `reconciliation_records` |
| Back office | `server/api/admin.js` (roles, maker-checker) |

## Banking engines
- **Ledger** (`ledger.js`): double-entry, balanced entries enforced in code and checked by reconciliation;
  postings and journal entries immutable (DB triggers); balances derived from postings; available =
  posted − active holds; reversals post mirror entries.
- **Accounts** (`accounts.js`): account numbers with check digit, ownership checks, status lifecycle
  (active, frozen, restricted, closing, closed) and debit/credit permissions.
- **Transactions** (`transactions.js`): initiate → validate → risk → hold → authorize → process → settle/fail;
  idempotency; external rail settlement; review approve/reject; customer cancellation; reversals; refunds.
- **Risk** (`risk.js`): watchlist recipients, velocity, duplicates, new-beneficiary large amounts, abnormal amount,
  new-device amount, recent auth failures → approve / review / reject; fees and limits policy.
- **Payments** (`payments.js`): billers, saved billers, scheduled and recurring payments, QR Ph (EMV TLV + CRC16),
  payment requests, cash in/out.
- **Cards** (`cards.js`): Luhn PANs on a test BIN, encrypted PAN/CVV, reveal, activation, freeze, PIN, controls,
  replacement, lost/stolen, card authorization against controls.
- **Savings** (`savings.js`): goal accounts, deposits/withdrawals, auto-save schedules, daily actual/365 interest with
  20% final withholding tax, idempotent per account per day.
- **KYC** (`kyc.js`): onboarding state machine, ID/selfie capture, provider decision, sanctions flag, risk rating,
  manual review queue.
- **Notifications** (`notifications.js`): inbox + push/email/SMS adapters, preferences (security always on).
- **Reporting** (`reports.js`): spending by category, monthly trends, budgets, statements (CSV/HTML), reconciliation.
- **Audit** (`audit.js`): append-only audit log with secret scrubbing.

## Money transfer state machine
```mermaid
stateDiagram-v2
  [*] --> initiated: POST /api/transfers (idempotency key, PIN)
  initiated --> failed: risk reject
  initiated --> pending: risk review (funds held)
  initiated --> authorized: risk approve (funds held)
  pending --> authorized: checker approves
  pending --> failed: checker rejects (hold released)
  pending --> cancelled: customer cancels (hold released)
  authorized --> processing
  processing --> completed: on-us / rail success (posted, hold captured)
  processing --> processing: rail pending (hold kept, settlement job polls)
  processing --> failed: rail declined (hold released)
  completed --> reversed: maker-checker reversal (mirror entries)
  completed --> refunded: payee refund (new credit)
```

## Ledger postings (examples)
| Event | Debit | Credit |
|---|---|---|
| On-us transfer ₱100, fee ₱0 | Sender deposit 100 | Recipient deposit 100 |
| InstaPay ₱100 + ₱15 fee | Sender deposit 115 | InstaPay clearing 100, Fee income 15 |
| Bill ₱500 + ₱10 fee | Customer deposit 510 | Biller remittance payable 500, Fee income 10 |
| Cash in from linked bank ₱1,000 | Settlement account 1,000 | Customer deposit 1,000 |
| Daily interest ₱1.00 gross | Interest expense 1.00 | Customer deposit 0.80, Withholding tax payable 0.20 |

## Entity relationship diagram
```mermaid
erDiagram
  users ||--|| customer_profiles : has
  users ||--o{ kyc_verifications : "verified by"
  users ||--o{ sessions : opens
  users ||--o{ trusted_devices : trusts
  users ||--o{ otp_challenges : receives
  users ||--o{ bank_accounts : owns
  users ||--o{ linked_bank_accounts : links
  bank_accounts ||--|| ledger_accounts : "backed by"
  ledger_accounts ||--o{ ledger_postings : has
  journal_entries ||--|{ ledger_postings : "balanced lines"
  transactions ||--o{ journal_entries : "posted as"
  transactions ||--o{ holds : reserves
  transactions ||--o{ transaction_events : timeline
  transactions ||--o{ transaction_fees : charges
  transactions ||--o{ risk_events : scored
  transactions ||--o| external_settlements : "settled via rail"
  transactions ||--o| bill_payments : "is a"
  users ||--o{ transactions : initiates
  bank_accounts ||--o{ transactions : "source/destination"
  users ||--o{ beneficiaries : saves
  users ||--o{ transfer_quotes : requests
  users ||--o{ payment_requests : creates
  billers ||--o{ bill_payments : receives
  billers ||--o{ saved_billers : saved
  users ||--o{ saved_billers : saves
  users ||--o{ scheduled_payments : schedules
  scheduled_payments ||--o{ bill_payments : triggers
  merchants ||--o| ledger_accounts : settles
  users ||--o{ cards : holds
  bank_accounts ||--o{ cards : "linked to"
  cards ||--|| card_controls : "controlled by"
  users ||--o{ savings_goals : sets
  savings_goals ||--|| bank_accounts : "goal account"
  bank_accounts ||--o{ interest_records : earns
  users ||--o{ budgets : plans
  users ||--o{ notifications : receives
  users ||--|| notification_prefs : prefers
  users ||--o{ transaction_limits : "custom limits"
  users ||--o{ support_tickets : raises
  users ||--o{ compliance_reviews : "subject of"
  admin_users ||--o{ admin_sessions : opens
  admin_users ||--o{ admin_approvals : "maker / checker"
```
Also: `fee_schedule`, `audit_logs` (append-only), `reconciliation_records`, `notification_outbox`, `meta`.

## Philippine integration readiness
Adapter interfaces in `server/adapters/sandbox.js`: `submitTransfer('instapay'|'pesonet')`, `pollTransfer`,
`nameInquiry`, `BANKS` (participant directory), QR Ph `encode/parse` (`server/lib/qrph.js`, sandbox GUID),
`billerValidate/billerPay`, `kycCheck`, `messaging.sms/email/push`, `cashAgents`. PHP formatting throughout,
InstaPay ₱50,000 per-transaction cap, PESONet cut-off messaging. Replace each adapter with an authorized
provider integration; no live endpoints, credentials or partnerships are implied.

## Deployment notes
- Configure via env: `APP_MODE=production`, `PORT`, `DB_FILE` (or swap to PostgreSQL), `PIN_PEPPER`,
  `CARD_DATA_KEY` (32-byte hex), `TOKEN_KEY`, `BRAND_NAME`. Production mode refuses to start without secrets
  and disables sandbox endpoints and OTP echoing.
- Terminate TLS in front (HSTS), run behind a WAF, store secrets in a KMS / secret manager.
- Run `npm test` in CI; schedule `reconcile()` daily (already in `jobs.js`) and alert on mismatches.
