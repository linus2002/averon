# Development checklist

Status: ✅ done · 🧪 simulated (sandbox adapter) · 🔌 externally dependent (needs a licensed provider or partner) · ⏳ not done

## Product modules
| Module | Status | Notes |
|---|---|---|
| Design system extraction (verbatim kit) | ✅ | `scripts/extract-kit.mjs`, byte-identical CSS |
| Onboarding & KYC flow (20 screens) | ✅ / 🧪 | Decisions come from the sandbox e-KYC adapter |
| Login, new-device OTP, PIN unlock, forgot password, recovery | ✅ / 🧪 | OTP delivered via sandbox outbox |
| Biometric unlock & approvals | 🧪 | Simulated prompt in web; needs native Keychain/Keystore |
| Dashboard, account switching, show/hide balance | ✅ | |
| Accounts, statements (CSV / printable PDF), limits, closure request | ✅ | Closure completes in back office |
| Transfers: own, on-us, InstaPay, PESONet, beneficiaries, review, PIN, result, receipt, share | ✅ / 🧪 | External rails simulated |
| Scheduled & repeating transfers (once / weekly / monthly, end date, pause, resume, cancel, reminders) | ✅ | Sent by the schedules job; balance, limits and risk checked on each send date |
| Cash in / cash out (linked bank, OTC, pickup) | ✅ / 🧪 | Agent network simulated |
| Bills: directory, search, saved, validation, pay, schedule, recurring, history, reminders | ✅ / 🧪 | Fictional sandbox billers |
| QR Ph: scan, upload, paste, merchant + P2P pay, personal QR, requests, invalid QR | ✅ / 🧪 | Sandbox GUID; camera needs HTTPS or localhost |
| Cards: virtual/physical, reveal, activate, freeze, PIN, controls, replace, lost/stolen, history | ✅ / 🧪 | Test BIN, no card network |
| Savings goals, auto-save, interest with 20% withholding tax, analytics, budgets | ✅ | |
| Notifications: center, details, preferences; push/email/SMS dispatch | ✅ / 🧪 | Delivery logged to `notification_outbox` |
| Profile, contact change, address, password, PIN, devices, sessions, privacy, help, support, legal | ✅ | Legal texts are drafts for legal review |
| Installable app (web manifest, offline app shell, Averon icon) | ✅ | `public/manifest.webmanifest`, `public/sw.js`; PNG icons and Android APK need the final logo file ⏳ |
| Time deposits (1/3/6/12 months, interest + 20% tax at maturity, early close forfeits interest) | ✅ | Locked deposit account per placement; paid out by the jobs runner |
| Mobile load & data (network detection, regular load, data and combo promos) | ✅ / 🧪 | Sandbox load aggregator; failed top-ups are reversed |
| Request money & split a bill (pay, decline, remind, cancel, 7-day expiry) | ✅ | On-us transfers with limits, fraud rules and PIN |
| Rewards & cashback (1 pt per ₱100 on card / QR / bills / load, 100 pts = ₱10) | ✅ | Paid from REWARDS_EXPENSE; points removed on reversal or refund |
| Averon AI assistant | ✅ | Rule-based answers from the customer's data (no LLM) |
| Back office (customers, KYC review, monitoring, reconciliation, tickets, fees, limits, audit, maker-checker) | ✅ | Web console at `/admin` (`public/admin.html`, `public/js/admin.js`) |

## Engines & platform
| Item | Status |
|---|---|
| Double-entry ledger, holds, reversals, refunds, immutability, reconciliation | ✅ |
| Idempotency, duplicate detection, limits, fees, risk rules, manual review | ✅ |
| Auth: hashing, sessions, rotation, lockouts, step-up, rate limiting | ✅ |
| Automated tests (22 integration tests) | ✅ `npm test` |
| Visual check against kit | ✅ manual in browser (desktop frame); automated visual regression ⏳ |
| PostgreSQL migration, horizontal scaling, queue-based jobs | ⏳ |
| Native shell (iOS/Android), push notifications (APNs/FCM), certificate pinning | ⏳ |
| InstaPay / PESONet participation via a BSP-supervised bank, QR Ph switch | 🔌 |
| Biller aggregator, e-KYC vendor, sanctions/AML screening provider, SMS gateway | 🔌 |
| BSP licensing, AMLC registration, Data Privacy Act compliance (NPC), external pen test | 🔌 |

**Not production-ready.** Production requires authorized integrations, an independent security assessment
and regulatory approvals. Simulated KYC does not satisfy BSP / AMLC requirements.
