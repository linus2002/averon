# Extracted design system (LUX mobile banking UI kit v1.0)

Source of truth: `design/mobile-bank-ui-kit.html`. Extracted verbatim by `scripts/extract-kit.mjs` into
`public/kit/lux.css` (style block), `public/kit/sprite.svg.html` (65 icons + illustration gradients),
`public/kit/illustrations.json` (10 state illustrations) and `public/kit/manifest.json`.
The extractor verifies byte equality; re-run it whenever the kit changes.

## Screen and layout
- Phone frame 340 × 736, radius 52, safe areas 54 top / 110 bottom, side padding 16.
- On real phones (`≤ 520px`) `public/app.css` turns the frame into the full viewport and uses
  `env(safe-area-inset-*)`. This is the only layout adaptation; it adds no visual tokens.

## Tokens (from `:root`)
| Group | Values |
|---|---|
| Surfaces | bg `#060706`, bg-2 `#0b0d0c`, s1 `#111312`, s2 `#181b19`, s3 `#212522`, s4 `#2b302c` |
| Text | text `#f3f6f2`, text-2 `#a2aaa4`, text-3 `#6b736d`, ink `#0b0d0c` |
| Lime | 100 `#f1ffd0` … 400 `#b8f03c` … 900 `#1c3307` |
| Semantic | positive `#4ade6b`, confirm `#1fb83a`, negative `#ff7070`, warning `#f3ba2f`, info `#5b8cff` |
| Gradients | lime (hero card / insight / primary), green (confirm), card (charcoal) |
| Radius | xs 8, sm 12, row 16, card 22, sheet 28, phone 52, pill 999 |
| Spacing | 4-px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48 |

## Typography
Poppins only, weights 300/400/500/600 (never 700+), no uppercase. The bank brand is "Averon", written as in the logo (the kit's "LUX" placeholder brand is replaced).
Scale: balance xl 34/500, balance 28–30/500, amount light 24/300, title 17/500, section 15/500,
body 14/400, row 13/500, caption 12/400, meta 11/400.

## Usage rules applied in the app
- One lime hero element per screen (bank card, AI insight, or primary CTA). Green for money confirmation
  (`btn-green`, `.swipe`). `btn-danger` for destructive actions.
- Money: hero balances `₱175,850<span class="dec">.11</span>`; transaction rows `+250.98 PHP` / `-150.00 PHP`;
  time and date `13:33:44 · 2026-10-15` (kit `txn-meta`).
- Every data screen has loading (kit `.sk` skeletons), empty and error states using kit illustrations
  (`ml-no-activity`, `ml-no-results`, `ml-error`, `ml-offline`, `ml-success`, `ml-loading`, `ml-no-alerts`,
  `ml-locked`, `ml-empty-portfolio`, `ml-ai`).

## Component inventory used
Layout `phone, screen, m-top, m-title, m-sec, m-sheet, bnav, fab, bottom-dock, pay-sheet` ·
Buttons `btn-lime/green/dark/white/ghost/danger/outline, btn-xs/sm/lg/block, ib (+sm/xs/white/lime/green/plain), swipe` ·
Inputs `field, input, input-wrap, input-pill, select.input, textarea.input, amount-input, quick-amts, otp, pin-dots, keypad/key, composer` ·
Controls `switch, check, radio, segmented (+lime/subtle), range, chip, tf` ·
Display `m-card, m-group, bank-card (+dark), insight, mini, action(s), txn, tile, tag, delta, avatar, sum-row, setting, group-list, bubble, ai-chip, hscroll` ·
Charts `sbars, donut, progress (+striped/red/green), legend` ·
Feedback `m-toast, toast, sheet, m-dialog, alert, sk, spinner, dots, empty`.

## New screens extend the kit (not in the kit's 9 reference screens)
All non-reference screens (onboarding/KYC, bills, QR, cash in/out, cards management, savings, insights,
notifications, profile/security, statements, support, legal) are compositions of the components above.
Reference screens reproduced: Home (`/home`), Wallet-style card screen (`/cards`), Send money review
(`/send/review`), Transaction history (`/activity`), AI assistant (`/assistant`), Passcode (`/unlock`).
The kit's Portfolio, Coin detail and Swap screens are crypto screens with no banking requirement and are
not used; their components (orange area chart, coin badges, swap card) are left unused.
