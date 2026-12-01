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

### Cross-origin access (`ALLOWED_ORIGINS`)

The Android app's page is bundled in the APK (origin `http://localhost`), so it calls the customer API
cross-origin. `ALLOWED_ORIGINS` is a comma list of exact origins allowed to do that (CORS, no wildcard, no
credentials). Unset: `http://localhost`, `https://localhost`, `capacitor://localhost` in sandbox mode, none
(same origin only) in production. Set it to an empty value to allow none. See `docs/SECURITY.md`.

## Android test build (APK)

`mobile/` wraps the same web app (`public/`) in an Android app with [Capacitor](https://capacitorjs.com).
It is a **sandbox test build** (no real money), signed with a public test key (`mobile/signing/`).

### Install on a phone

1. Open the repository's **Releases** page on GitHub on the phone and open **Test build** (a pre-release,
   rebuilt on every push to `main` that changes `public/` or `mobile/`).
2. Download **`averon-test.apk`**. When Android asks, allow your browser to **Install unknown apps**
   (Settings → Apps → Special app access → Install unknown apps → your browser → Allow).
3. Open the APK and install. Later test builds install over this one (same key, higher version);
   your saved server address stays.

### Server address

In a browser the app talks to the server that served it. The Android app has no server of its own: on first
launch it shows **Connect to your server**, prefilled with the default the APK was built with
(`http://192.168.1.10:4300` unless the repository variable `AVERON_SERVER_URL` says otherwise). Tap
**Test connection** (it calls `GET /api/config` and shows the bank name and version, or what went wrong), then
**Save and continue**. Change it later under **Server settings** on the Welcome and Sign in screens, or
Profile → About → Server settings. Changing the server signs you out on that phone.

To use your PC as the server:

- Run `npm run dev` on the PC and use the PC's Wi-Fi address (`ipconfig` → IPv4 Address) with port 4300.
- The phone must be on the **same Wi-Fi** as the PC.
- **Windows Firewall:** the first time Node.js listens, allow it on **Private networks**. If the phone
  still cannot connect, allow the port in an admin PowerShell:

  ```powershell
  New-NetFirewallRule -DisplayName "Averon dev server" -Direction Inbound -Protocol TCP -LocalPort 4300 -Action Allow -Profile Private
  ```

  and make sure the Wi-Fi network is set to *Private* (Settings → Network & internet → Wi-Fi → your network).

### Build the APK locally (Windows)

Needs Node.js 22+, Android Studio (its bundled JDK 21) and the Android SDK. In PowerShell:

```powershell
cd mobile
npm ci
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:AVERON_SERVER_URL = "http://192.168.1.10:4300"   # optional: default server inside the app
npm run build:apk
```

`npm run build:apk` copies `public/` to `mobile/www/` (without the back office) and writes the default server
into `www/js/native-config.js`, runs `npx cap sync android` and `gradlew assembleRelease`, and writes
**`mobile/dist/averon-test.apk`** with its SHA-256. The same steps by hand:

```powershell
cd mobile
node scripts/prepare-web.mjs
npx cap sync android
cd android
.\gradlew.bat assembleRelease
```

(output: `mobile/android/app/build/outputs/apk/release/app-release.apk`). After changing anything in
`public/`, run the build again: the APK carries its own copy of the web app. Launcher icons are generated
from `public/img/brand/icon.svg` with `node scripts/render-icons.mjs` (headless Chrome) and committed.

### Point it at a hosted server later

- For everyone: set the repository variable **`AVERON_SERVER_URL`** (GitHub → Settings → Secrets and
  variables → Actions → Variables), e.g. `https://bank.example.com`, and run the **Android test build**
  workflow again. New installs default to it; existing installs keep their saved address until changed.
- On one phone: Server settings → type the address → Test connection → Save.
- The hosted server must allow the app's origin: in production mode set `ALLOWED_ORIGINS=http://localhost`.
  Use HTTPS for anything beyond local testing.

### GitHub workflow

`.github/workflows/android-test-build.yml` runs on pushes to `main` that touch `public/**`, `mobile/**` or the
workflow, and on demand (Actions → Android test build → Run workflow). It builds a release APK
(versionCode = run number, versionName `0.1.<run>`), signs it with the test key, or with your own key when the
secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD` exist (see `mobile/signing/README.md`), and replaces the **Test build** pre-release
(tag `test-build`) with the new `averon-test.apk` and its SHA-256.


## Hosted test server (so the APK works anywhere)

The phone app needs a server it can reach. On your PC that only works on the same Wi-Fi; a hosted
server works on mobile data and any network. The repo ships a `Dockerfile` (Node 24, only `package.json`,
`server/` and `public/` go into the image) and a `railway.json`, so any Docker host works; Railway is the
simplest because it deploys from this GitHub repo and supports a persistent volume.

**Railway (about US$5/month after the trial credit):**
1. Sign in at https://railway.com with GitHub → **New Project** → **Deploy from GitHub repo** →
   `linus2002/averon`. It builds from the `Dockerfile` automatically.
2. In the service: **Variables** → add `SANDBOX_STAFF_PASSWORD` = a private password (12+ characters).
   The other settings come from the Dockerfile (`APP_MODE=sandbox`, `DATA_DIR=/data`, `PORT=8080`, `TRUST_PROXY=1`).
3. **Add a volume** (right-click the service → *Attach volume*, or **+ New → Volume**) mounted at **`/data`**.
   Without it every redeploy starts a fresh bank.
4. **Settings → Networking → Generate Domain** (port 8080). You get `https://<name>.up.railway.app`.
5. Point the APK at it: set the repository variable **`AVERON_SERVER_URL`** (GitHub → Settings → Secrets and
   variables → Actions → Variables) to that address, then re-run the *Android test build* workflow, or change
   the default in `.github/workflows/android-test-build.yml`. Installed apps can also switch under **Server settings**.

What the hosted sandbox exposes: it is reachable by anyone with the address. Customer demo accounts
(`09171234567` / `Sandbox1234`) are shown on the sign-in screen and one-time codes come back in responses,
as in every sandbox. The back office uses `SANDBOX_STAFF_PASSWORD` (the published demo staff password is not
created when it is set). No real money moves. For real customers use `APP_MODE=production` (see above).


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
| `mobile/` | Android app (Capacitor wrapper around `public/`): `android/` project, icons, test signing key, build scripts |
| `docs/` | Design system, screen inventory, architecture + ERD, API, security, sandbox guide, checklist |
