# Averon mobile bank (sandbox)

Averon is a functional mobile banking app built on **your LUX mobile banking UI kit** (`design/mobile-bank-ui-kit.html`).
The kit's stylesheet, icon sprite and illustrations are extracted **verbatim** into `public/kit/` by
`scripts/extract-kit.mjs` and are not edited. Everything else is composed from kit classes and tokens.

> **Sandbox only.** No real bank, InstaPay/PESONet participant, QR Ph switch, biller, SMS gateway or
> e-KYC vendor is connected. All of these are mock adapters in `server/adapters/sandbox.js`.
> Nothing here is production-ready or regulator-approved (see `docs/CHECKLIST.md`).

## Run it

Requires Node.js 22.13+ (tested on 24). There are **no npm dependencies** and nothing to install.

```powershell
npm start
```

Open http://localhost:4300. The database seeds itself on first start.

The run mode is never guessed: `npm start`, `npm run dev` (restarts on file changes) and `npm run seed`
pass `--sandbox` for you. Starting the server any other way needs the mode spelled out, or it refuses to
start:

```powershell
node server/index.js --sandbox
```

```powershell
$env:APP_MODE = "sandbox"; node server/index.js
```

`APP_MODE=production` (or `--production`) turns off everything that exists only for testing: no one-time
codes in API replies, no demo customers or staff (and `npm run seed` refuses to run), no
`/api/sandbox/*` endpoints, no `data/dev-secrets.json`. It needs real secrets from the environment and
stops at start-up if one is missing or shorter than 32 characters: `PIN_PEPPER`, `CARD_DATA_KEY` (64 hex
digits = AES-256 key) and `TOKEN_KEY`. The first back-office superadmin is created once from
`ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_PASSWORD` (12+ characters) when there are no staff yet; remove
both afterwards. Behind a reverse proxy or load balancer set `TRUST_PROXY=1` so rate limits use the client
address from `X-Forwarded-For` (only when that proxy sets the header itself). Production mode does not make
this sandbox production-ready (see `docs/CHECKLIST.md`).

| What | Value |
|---|---|
| Demo customer | `09171234567` / `Sandbox1234`, banking PIN `147258` |
| Second customer (recipient) | `09179876543` / `Sandbox1234`, PIN `258369` |
| Back office (http://localhost:4300/admin, sandbox mode only) | `maker@bank.test`, `checker@bank.test`, `admin@bank.test` / `AdminSandbox123` |
| OTP codes | shown on screen ("Sandbox code"), because no SMS/email gateway is connected |

Other commands:

```powershell
npm test
```

```powershell
npm run seed
```

(`npm run seed` wipes and re-creates the sandbox database; sandbox mode only.)

## Where things are

| Path | Contents |
|---|---|
| `design/` | Your UI kit and master prompt (reference, untouched) |
| `public/kit/` | Kit CSS, sprite, illustrations, manifest — extracted verbatim |
| `public/app.css` | Layout-only shell rules (full-screen on phones, safe areas). No new colors/fonts/radii |
| `public/js/` | App shell, router, API client, kit behaviours, screens per module |
| `server/engines/` | Banking engines: ledger, accounts, transactions, risk, payments, cards, savings, KYC, notifications, reports, auth, audit |
| `server/api/` | Customer API (`routes.js`) and back-office API with maker-checker (`admin.js`) |
| `public/admin.html`, `public/js/admin.js` | Back-office console for staff, served at `/admin` |
| `server/db/schema.sql` | Normalized schema with constraints and immutability triggers |
| `test/` | Automated tests (ledger, idempotency, limits, auth, reversals, interest, QR, cards, concurrency, maker-checker) |
| `docs/` | Design system, screen inventory, architecture + ERD, API, security, sandbox guide, checklist |
