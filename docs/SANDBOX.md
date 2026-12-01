# Sandbox guide

Everything external is simulated by `server/adapters/sandbox.js`. No real money, bank, network or provider.

## Sandbox mode is explicit
The server never falls into sandbox mode by default. `npm start`, `npm run dev` and `npm run seed` pass
`--sandbox`; `npm test` sets `APP_MODE=sandbox` for the test server. Started any other way, the server needs
`--sandbox` or `APP_MODE=sandbox` (or `production`) and refuses to start without it. Only in sandbox mode:
- one-time codes are echoed in API replies (`sandboxCode`) and shown on screen;
- demo customers and staff (published passwords below) are seeded, and `npm run seed` works;
- random secrets are generated into `data/dev-secrets.json`;
- the `/api/sandbox/*` test tools exist (in production they are not registered at all, so they 404);
- the sign-in screens show the demo sign-ins.

Limits on the test tools: a simulated incoming transfer (`POST /api/sandbox/incoming`) is at most
₱100,000 per call; it and the card payment simulator (`POST /api/sandbox/card-purchase`) honour an
`Idempotency-Key` header (a repeat returns the first transaction with `replayed: true`; the app always
sends one), and both use the money rate limit.

## Accounts
- Customer: `09171234567` / `Sandbox1234`, PIN `147258` (Linus Aurin, 6 months of history, goals, budgets, cards).
- Second customer: `09179876543` / `Sandbox1234`, PIN `258369` (Maya Santos, recipient for on-us transfers).
- Admins (API at `/admin/api/*`): `maker@bank.test`, `checker@bank.test`, `admin@bank.test` / `AdminSandbox123`.
- Reset: `npm run seed` (wipes `data/bank.sqlite`).
- Sign-ups that never verified the mobile or the email do not reserve them: after 30 minutes a new
  registration with the same mobile / email takes the row over, and a job deletes them after 24 hours.

## Test values
| Area | Input | Outcome |
|---|---|---|
| InstaPay / cash out to bank | amount ending in **.13** | Receiving bank declines → `failed`, hold released |
| InstaPay | amount ending in **.77** | Stays pending ~20 s, then settles |
| InstaPay / PESONet | amount ending in **.31** | Pending ~20 s, then returned by the receiving bank → `failed`, hold released, customer notified |
| PESONet | any amount | Pending, settles in the next batch (~30 s) |
| Any bank account number | ending in **0000** | Account not found |
| Biller reference | ending in **0000** | Biller cannot find the account |
| Onboarding ID number | ending in **000** | KYC rejected |
| Onboarding ID number | ending in **999** | Manual review (approve in back office) |
| Recipient name | contains "blocked recipient" | Watchlist → rejected |
| Transfer ≥ ₱50,000 to a beneficiary saved < 24 h, or typed in and never paid before | | Held for compliance review |
| Activate a physical card | the activation sheet shows the number "printed on the card" (`POST /api/sandbox/card-letter/:id`) | Card active after the card PIN and banking PIN |
| Forgot password | birth date on file (Linus `1994-06-12`) + the sandbox code | New password; a wrong birth date counts as a wrong code |
| 6+ outgoing payments within 10 min | | Velocity rule rejects |
| Same payee + amount within 2 min | | Duplicate confirmation |
| Card payment simulator (card screen) | international while off / frozen card / over daily limit | Declined with reason |
| OTC cash in | open the transaction | "Simulate payment at the counter" button |
| Bank transfer cash in | "Simulate an incoming ₱1,000 InstaPay" | Credit + notification |
| QR | "Sandbox merchants" on the scan screen, or paste/upload a code | Merchant payment |

## Back office examples (PowerShell)
```powershell
$t = (Invoke-RestMethod -Method Post http://localhost:4300/admin/api/login -ContentType application/json -Body '{"email":"checker@bank.test","password":"AdminSandbox123"}').token
```
```powershell
Invoke-RestMethod http://localhost:4300/admin/api/reviews -Headers @{Authorization="Bearer $t"}
```
```powershell
Invoke-RestMethod -Method Post http://localhost:4300/admin/api/reconciliation/run -Headers @{Authorization="Bearer $t"}
```
Decide a review: `POST /admin/api/reviews/:id/decide {"decision":"approve","notes":"..."}` (checker).
Request a reversal as maker: `POST /admin/api/approvals {"action":"reverse_transaction","reason":"...","payload":{"transactionId":"tx_..."}}`,
then approve it as checker: `POST /admin/api/approvals/:id/decide {"decision":"approve"}`.
