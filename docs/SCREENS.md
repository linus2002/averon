# Screen inventory, navigation and user flows

Legend: **K** = kit reference screen reproduced, **E** = new screen composed from kit components.
Every data screen has loading (skeleton), empty and error/offline states. Every button is wired.

## Navigation
Bottom nav (kit floating pill): **Home** `/home` · **Cards** `/cards` · **Activity** `/activity` · **Profile** `/profile`,
plus the AI action button → `/assistant`. All other screens are pushed with a back button (kit `m-top`).
Signed-out entry: `/splash` → `/welcome` / `/unlock` (remembered device) / `/login`.

## A. Authentication & onboarding (`public/js/screens/auth.js`)
| ID | Route | Screen | Notes |
|---|---|---|---|
| A01 | `/splash` | Splash (E) | Routes to unlock if a user is remembered on the device |
| A02 | `/welcome` | Welcome (E) | Open an account / Sign in |
| A03 | `/login` | Login (E) | Mobile or email + password; lockout after 5 failures |
| A04 | `/login/otp` | New device OTP (E) | SMS code before a session is issued on an untrusted device |
| A05 | `/unlock` | Passcode (K) | 6-digit PIN, biometric key, 5 attempts then 30 min lock |
| A06 | `/forgot` | Forgot password (E) | Identifier → SMS OTP → new password (signs out all devices) |
| A07 | `/recover` | Account recovery (E) | Birth date + ID last 4 → email OTP → new password; revokes devices |
| A08 | `/register` | Registration (E) | Mobile, email, password, terms consent |
| A09 | `/onboarding/verify` | Mobile + email OTP (E) | Resend with cooldown |
| A10 | `/onboarding/personal` | Personal information (E) | 18+ check, name as on ID |
| A11 | `/onboarding/address` | Address (E) | 4-digit PH postal code |
| A12 | `/onboarding/employment` | Employment & income (E) | AML fields; drives customer risk rating |
| A13 | `/onboarding/identity` | Identity verification + government ID (E) | PhilSys, passport, driver's license, UMID, PRC; photo capture/upload |
| A14 | `/onboarding/selfie` | Selfie & liveness (E) | Camera with 3 guided prompts; upload fallback |
| A15 | `/onboarding/pin` | Create banking PIN (E) | Rejects repeated/sequential PINs; confirm step |
| A16 | `/onboarding/biometric` | Biometric setup (E) | Optional |
| A17 | `/onboarding/review` | Account review (E) | Edit any section, certification + consent |
| A18 | `/onboarding/pending` | Verification pending (E) | Polls; manual-review variant |
| A19 | `/onboarding/success` | Registration success (E) | Accounts + virtual card opened |
| A20 | `/onboarding/rejected` | Verification rejected (E) | Reason + retry |

## B. Dashboard (`home.js`)
| B01 | `/home` | Home (K) | Total / per-account balance (account switcher), show/hide, available vs current & holds, quick actions, spend & savings minis, insight, recent activity |
|---|---|---|---|
| B02 | `/assistant` | Averon AI (K) | Deterministic answers from the customer's own data (spending, budgets, goals, bills, balances); voice input where supported |

## C. Accounts (`accounts.js`, `activity.js`, `tx.js`)
C01 `/accounts` list · C02 `/accounts/:id` details (number + copy, status, limits, rename, closure request) ·
C03 `/accounts/:id/statements` · C04 `/accounts/:id/statements/:y/:m` (summary, CSV + printable PDF download) ·
C05 `/activity` history (K: search, All/Received/Sent, filters: type, status, date, account; load more) ·
C06 `/tx/:id` details/receipt (timeline, share, cancel held payment, report a problem).

## D. Transfers (`transfer.js`, `tx.js`)
D01 `/send` hub (saved recipients, rails) · D02 `/send/own` · D03 `/send/lux` (mobile or account no.) ·
D04 `/send/bank?rail=instapay|pesonet` (bank + account, name inquiry) · D05 `/send/amount` (kit keypad, source, purpose, note, fee) ·
D06 `/send/review` (K "Send money": fee breakdown, quote expiry) · PIN/biometric sheet · processing state in sheet ·
D07 `/result` success / pending / failed / under review · D08 `/recipients` · D09 `/recipients/new` · QR transfer → G ·
D10 "When" sheet on `/send/amount` (now, once, weekly, monthly, optional end date; review shows the schedule) · D11 `/send/scheduled` scheduled & repeating transfers (next date, last result, pause / resume / cancel).

## E. Cash in / out (`cash.js`)
E01 `/cash-in` methods · E02 `/cash-in/linked` linked banks (link with PIN, unlink) · E03 `/cash-in/amount` ·
E04 OTC pay code + instructions (result) · E05 `/cash-in/transfer` account details for InstaPay/PESONet ·
E06 `/cash-out` · E07 `/cash-out/bank` (name inquiry) · E08 `/cash-out/otc` (multiples of ₱100) ·
E09 `/cash-out/review` fee breakdown → PIN → result with claim code.

## F. Bills (`bills.js`)
F01 `/bills` (search, saved billers, categories) · F02 `/bills/category/:code` · F03 `/bills/search` ·
F04 `/bills/pay/:id` (reference validation, amount, account, save) · F05 `/bills/review` (pay now or schedule once/weekly/monthly) ·
F06 receipt (result + `/tx/:id`) · F07 `/bills/history` · F08 `/bills/scheduled` (pause, resume, cancel; reminders a day before).

## G. QR banking (`qr.js`)
G01 `/qr/scan` (camera, upload image, paste, sandbox merchants) · G02 `/qr/invalid` · G03 `/qr/pay` (fixed or open amount, swipe to pay + PIN) ·
G04 `/qr/me` personal QR Ph, share/copy, payment request with amount, request list.

## H. Cards (`cards.js`)
H01 `/cards` (lime virtual card hero, other cards, reveal PAN/CVV for 30 s after PIN, order physical card) ·
H02 `/cards/:id` (freeze/unfreeze, details, controls: online, international, contactless, ATM, daily limit; change PIN;
activate; replace; report lost/stolen; card transactions; sandbox card payment simulator).

## I. Savings & money management (`savings.js`)
I01 `/savings` overview + interest breakdown · I02 `/savings/new` · I03 `/savings/:id` goal details, auto-save, close ·
I04 `/savings/:id/add` · I05 `/savings/:id/withdraw` · I06 `/savings/:id/edit` · I07 `/savings/interest/:accountId` ·
I08 `/insights` spending analytics (month switcher, monthly bars, donut, categories, merchants) · I09 `/budgets`.

## J. Notifications (`notifications.js`)
J01 `/notifications` (All, Payments, Security, Reminders, Updates; mark all read) · J02 `/notifications/:id` · J03 `/notifications/settings`.

## K. Profile & settings (`profile.js`)
K01 `/profile` · K02 `/profile/personal` · K03 `/profile/contact` (change mobile/email with PIN + OTP) · K04 `/profile/address` ·
K05 `/security` (biometrics, devices, sessions, recent activity) · K06 `/security/password` · K07 `/security/pin` ·
K08 `/limits` · K09 `/privacy` (consent, data access request) · K10 `/help` · K11 `/support` · K12 `/support/new` (incl. report a transaction / dispute) ·
K13 `/legal/terms` · K14 `/legal/privacy` · Sign out / sign out and forget device.

## End-to-end flows
- **Registration**: A02 → A08 → A09 (mobile, email) → A10 → A11 → A12 → A13 → A14 → A15 → A16 → A17 → A18 → A19 → B01.
- **Money transfer**: B01 → D01 → D02/D03/D04/D08 → D05 → server quote (balance, limits, fee) → D06 → PIN/biometric →
  server: idempotency → risk → hold → post / rail → D07 → C06 receipt → share.
- **Bills**: B01 → F01 → F02/F03/saved → F04 (validate reference) → F05 → PIN → D07 → C06.
- **QR**: B01 → G01 → validate (CRC, network, PHP) → identify payee → G03 amount → swipe → PIN → D07.
- **Card**: B01 → H01 → H02 → action (freeze, reveal, replace…) → PIN → confirmation toast / alert.

## Alternative flows (handled)
| Situation | Behaviour |
|---|---|
| Insufficient funds | Blocked at amount entry (client) and quote + execution (server, `insufficient_funds`) |
| Limit exceeded | `limit_per_txn` / `limit_daily` with remaining allowance |
| Invalid recipient | Name inquiry fails → field error; QR for unknown account → G02 |
| Wrong PIN | Shake + attempts left; locked after 5 for 30 min |
| Duplicate request | Same idempotency key → original result; same payee + amount within 2 min → confirm dialog |
| Failed rail | Status `failed`, hold released, notification, result screen explains |
| Pending (rail or risk review) | Funds held, result "On its way" / "Under review", cancellable while in review |
| Expired review/quote | Back to amount with a message |
| Expired session / idle | Refresh token rotation; else unlock screen; idle lock after 10 min |
| Revoked session / reuse | Signed out with notice |
| Network interruption | Offline error state with retry, top banner on offline/online, automatic refresh on reconnect |
| Cancellation | Any PIN sheet, sheet or dialog can be dismissed without side effects |


## L. Added features
| Route | Screen | Notes |
|---|---|---|
| `/deposits` | Time deposits | Rates by term, running and closed deposits |
| `/deposits/new` | Open a time deposit | Term, amount, source and payout accounts, live estimate, PIN |
| `/deposits/:id` | Time deposit details | Progress to maturity, interest breakdown, receipts, close early |
| `/load` | Buy load | Own / recent numbers, network detection, regular, data, combo and text promos, history |
| `/requests` | Request & split | To pay (pay / decline), sent (remind / cancel), splits with progress |
| `/requests/new` | Request money | Mobile or account number lookup, amount, note |
| `/requests/split` | Split a bill | Up to 10 people, include my share, equal-share preview |
| `/rewards` | Rewards | Points and cash value, how to earn, redeem as cashback, history |

Entry points: Home → More services; Savings → Time deposits.
