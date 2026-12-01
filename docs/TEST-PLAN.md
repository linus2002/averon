# Averon manual test checklist

Tap through each flow on a phone (Android Chrome and iPhone Safari) and on a computer browser.
Tick each step, and note anything that looks or behaves wrong: the screen, what you did, what you
expected and what happened, with a screenshot.

**Before you start**
- Open http://localhost:4300 (on a phone on the same Wi-Fi, use the PC's IP address instead of localhost).
- Customer A: Linus Aurin, `09171234567` / `Sandbox1234`, PIN `147258`
- Customer B: Maya Santos, `09179876543` / `Sandbox1234`, PIN `258369`
- Staff: `maker@bank.test`, `checker@bank.test`, `admin@bank.test` / `AdminSandbox123` at http://localhost:4300/admin
- One-time codes appear on screen as "Sandbox code".
- To start over with fresh data, stop the server and run `npm run seed` (this wipes all sandbox data).

Use two browsers (or a normal and a private window) to be Linus and Maya at the same time.

---

## 1. Sign up and sign in
| # | Do this | Expect |
|---|---|---|
| 1.1 | Open the app signed out | Welcome carousel with Averon branding; "Open an account" and "Sign in" |
| 1.2 | Open an account with a new mobile number and email | Codes are sent (shown as Sandbox code); each onboarding step saves and moves on |
| 1.3 | Finish onboarding (ID photo, selfie, PIN `123456` then a valid PIN) | Simple PINs like 123456 or 111111 are rejected; account opens with a virtual card |
| 1.4 | Sign out, sign in as Linus on a new browser | Asks for a one-time code first, then shows Home |
| 1.5 | Enter a wrong password 5 times | Account locks for 15 minutes with a clear message |
| 1.6 | Forgot password → enter your birth date and the SMS code → set a new password (Linus: birth date 12 Jun 1994) | A wrong birth date is refused like a wrong code ("Wrong code or birth date"); with both right, sign-in works with the new password; other devices are signed out |
| 1.7 | Leave the app idle for 10 minutes | App locks and asks for the PIN; anything half-filled (transfer, forms) is gone after unlocking |
| 1.8 | Reload the page while signed in | Stays signed in, or asks for the PIN on the unlock screen |
| 1.9 | On the unlock screen, tap the 6th digit and then keep tapping quickly | The PIN is sent once (a wrong PIN shows "4 attempts left", never "3") |
| 1.10 | Forgot password for a number that has no account | Same screen and messages as for a real account; no code arrives |
| 1.11 | Recover account with the wrong ID ending 5 times | "Those details do not match" each time, then recovery pauses for 24 hours (same for unknown numbers) |
| 1.12 | Turn on biometrics, sign out, unlock with biometrics | Unlocks; after "Sign out and forget this device" the next sign-in needs password and code |
| 1.13 | Open an account: fill the form, tap "terms", then Back | The form is still filled in (password too) |
| 1.14 | During onboarding, tap Back on Address, Employment, ID… | Goes to the previous step (never to Welcome); Personal has no Back, only X (save and exit) |
| 1.15 | On the review, tap Edit on Address, save | Returns to the review (no need to redo ID and selfie); Contact shows "Verified" with a note instead of Edit |
| 1.16 | On "Verify your mobile number", reload the page right away | "A code was already sent…" with a resend timer; the code from before still works |
| 1.17 | Forgot password → get a code, go back to Sign in, tap Forgot password again | Starts fresh (asks for the number again); "Use a different number or start again" on the code step |
| 1.18 | Leave a screen (e.g. an account) idle until the app locks, then unlock | Returns to that screen, not Home |
| 1.19 | On the QR scanner or the selfie step, go Back or tap a tab | The camera light goes off right away |

## 2. Home and navigation
| # | Do this | Expect |
|---|---|---|
| 2.1 | Tap each bottom tab: Home, Cards, Activity, Profile | The tapped tab is highlighted; each screen loads |
| 2.2 | Tap the eye icon on the balance | Amounts are hidden everywhere on Home; tapping again shows them |
| 2.3 | Tap "Total balance" and switch accounts | Balance changes to the selected account |
| 2.4 | Tap More | List includes Buy load, Pay bills, Request & split, Rewards, Time deposits and more; each opens |
| 2.5 | On any inner screen, tap the back arrow and the phone/browser back button | Goes back one step, never to a blank or wrong screen |
| 2.6 | Turn off Wi-Fi and open a screen | "You're offline" message with Try again; reconnecting refreshes (a half-filled form is never wiped) |
| 2.7 | Reload an inner screen (e.g. a card's settings, a goal's Add money), then tap Back | Goes to its parent (Cards, the goal), not always Home |
| 2.8 | Tap the tab you are on, then switch tabs a few times and press Back | No extra history: Back does not cycle through tabs |
| 2.9 | Open `#/nowhere` | Small "Page not found" with a Home button |
| 2.10 | Type in a form, then pull down to refresh (or reconnect) | The form keeps what you typed; screens with only data (Home, Accounts…) refresh |
| 2.11 | Home "this month" on a new account, then after some money in/out | No percentage while the starting balance is about zero; then a sensible one-decimal percentage |
| 2.12 | Home "Recent activity" after a few days of savings interest | No daily interest rows; one "Interest this month" line instead. Home and Accounts show the same "Total balance" |

## 3. Sending money
| # | Do this | Expect |
|---|---|---|
| 3.1 | Send ₱500 to Maya by mobile number | Recipient name shows as "Maya S."; review shows ₱0 fee; PIN; success receipt |
| 3.2 | As Maya, check Home and notifications | ₱500 received from Linus A. |
| 3.3 | Send to another bank by InstaPay (pick a bank, 10–16 digit number) | Name check, ₱15 fee shown on review, result screen |
| 3.4 | Try ₱60,000 by InstaPay | Warning that InstaPay is limited to ₱50,000 |
| 3.5 | Try more than your balance | "Not enough balance" before the review |
| 3.6 | Send the same amount to the same person twice within 2 minutes | Asks "Send again?" before sending the second |
| 3.7 | Enter a wrong PIN 5 times | PIN locks for 30 minutes |
| 3.8 | Save a recipient (asks for the PIN), then send to them from the Send screen | Saved recipient opens straight to the amount |
| 3.12 | Send ₱50,000 or more to someone you have never paid, typing their number | The transfer is held for review ("Pending"), exactly as for a recipient saved less than 24 hours ago |
| 3.9 | Move money between your own accounts | Instant, free; starts empty even after an abandoned transfer with a schedule, purpose or note |
| 3.13 | To an Averon user: verify a mobile number, then switch to Account number | The verified name disappears; Continue needs a new check |
| 3.14 | Saved recipients → Add: enter an account | "Verify recipient" shows the bank-confirmed name first; then "Save recipient" asks for the PIN |
| 3.15 | Finish a transfer, tap Done, then press Back | Does not walk back into the finished transfer screens |
| 3.10 | Send by InstaPay to any bank, account number ending in **9999** (a sandbox watchlisted person) | Declined with "Declined by our security checks"; no money moves; the back office shows the hit under Risk events |
| 3.11 | Cash out to a bank account ending in 9999, typing any name | Declined the same way: the bank-confirmed name is screened, not the typed one |

## 4. Scheduled and repeating transfers
| # | Do this | Expect |
|---|---|---|
| 4.1 | Send money → amount → tap "When" → Monthly from next week | Review shows "Every month from …" and the button says "Schedule transfer" |
| 4.2 | Confirm with PIN | Goes to Scheduled transfers; shows next date, amount, recipient |
| 4.3 | Pause, then resume | Status changes each time with a confirmation message |
| 4.4 | Cancel | Asks to confirm; schedule disappears |
| 4.5 | Schedule "Once" with an end date | End date option is not offered for one-time transfers |
| 4.6 | Pause a one-time transfer and let its date pass | Only Cancel is offered, with a short explanation |
| 4.7 | Set the device to another time zone and schedule for the 1st | Goes out at 8:00 AM Philippine time on the 1st |

## 5. Bills, load, QR, cash
| # | Do this | Expect |
|---|---|---|
| 5.1 | Pay an electricity bill with reference `1234567890` | Fee shown; receipt with confirmation code |
| 5.2 | Enter a too-short reference | Clear error before paying |
| 5.3 | Schedule a monthly bill (tick "Save this biller"; cancel the PIN once) | Cancelling the PIN reopens the sheet with your date; the biller is saved; it appears in Scheduled payments (bills only, with links to scheduled transfers and auto-save); reminder the day before opens the right screen |
| 5.10 | Tap a saved biller, go back, tap another saved biller of the same company | Each opens with its own saved reference |
| 5.11 | Cash out to a bank → Review → Edit amount | The form is filled in with the bank, account and amount |
| 5.12 | Cash in over the counter | "Your cash-in code" with how long it is valid (not "Payment pending") |
| 5.13 | Link a second bank in Cash in | The new bank is selected; tapping a row selects it; the X unlinks |
| 5.4 | Buy ₱50 load for "My number" | Network detected as Globe; success receipt; ₱50 deducted |
| 5.5 | Buy load for a number ending in 0000 | Fails with a clear message; money is returned |
| 5.6 | Buy a data promo for a Smart number | Promo list matches the network |
| 5.7 | Receive → show my QR, create a payment request with an amount | QR shows the amount |
| 5.8 | Scan a sandbox merchant QR and pay | Swipe to pay, PIN, receipt |
| 5.9 | Cash in from a linked bank (asks for the PIN); cash out over the counter | Fees and claim code shown; Profile → Transaction limits shows "Add money from linked banks" with today's use |

## 6. Cards
| # | Do this | Expect |
|---|---|---|
| 6.1 | Cards → Details (enter PIN) | Card number and CVV show for 30 seconds, then hide again |
| 6.2 | Freeze the card, try a sandbox purchase, unfreeze | Purchase declined while frozen; works after unfreezing |
| 6.3 | Turn off online payments, try an online purchase | Turning off needs no PIN; the purchase is declined with a reason |
| 6.5 | Turn on international payments, or raise the daily card limit | Asks for the PIN first; cancelling leaves the setting as it was |
| 6.6 | Order a physical card, then Activate it (the sandbox shows the number "printed on the card" in the activation sheet) | Card details cannot be shown before activation; activation asks for the 16-digit number, a new card PIN and the banking PIN; the last 4 digits alone are refused |
| 6.4 | Report lost or stolen | Asks to confirm; card blocked; replacement offered |
| 6.7 | Move the daily limit slider with the arrow keys | Starts at ₱100; saves once after you stop; the note explains it vs. the Card limit in Transaction limits |
| 6.8 | Open a virtual card's settings | No "Replace damaged card" |

## 7. Savings, time deposits, rewards
| # | Do this | Expect |
|---|---|---|
| 7.1 | Create a goal, add ₱1,000, withdraw ₱200 | Progress bar and balances update |
| 7.2 | Turn on auto-save weekly (asks for the PIN) | Shows the next auto-save date; turning it off needs no PIN |
| 7.3 | Savings → Open a time deposit: 6 months, ₱10,000 | Estimate shows interest, 20% tax and total on the maturity date |
| 7.4 | Confirm with PIN | Deposit shows as Running with days left; ₱10,000 left your account |
| 7.5 | Try sending money out of, or into, the deposit account | Blocked: it is locked |
| 7.6 | Close the deposit early | Warning shows the interest you lose; principal comes back, no interest |
| 7.10 | Open a time deposit on a 320 px screen | All four terms fit (2 × 2) |
| 7.11 | Edit a goal whose target date has passed (change only the name) | Saves |
| 7.12 | Raise the target of a reached goal | No longer shows "Reached" |
| 7.13 | Savings with a running time deposit | "Total saved" excludes it; a line shows the amount locked in time deposits |
| 7.14 | Accounts → a goal account | No "Close this account"; a note links to the goal |
| 7.7 | Rewards | 100 welcome points |
| 7.8 | Pay a ₱300 bill, then open Rewards | +3 points |
| 7.9 | Get cashback for 100 points | ₱10 lands in the chosen account; points drop by 100 |

## 8. Request money and split a bill
| # | Do this | Expect |
|---|---|---|
| 8.1 | As Linus, request ₱120 from Maya's number with a note | "Customer found: Maya S."; request appears under Sent |
| 8.2 | As Maya, open Request & split | Request under "To pay" with Pay and Decline |
| 8.3 | Maya pays with PIN | Money moves; Linus is notified; request shows Paid |
| 8.4 | Request again; Maya declines | Linus sees Declined |
| 8.5 | Split ₱1,000 with Maya, include my share | Preview shows ₱500 each; Maya gets a ₱500 request |
| 8.6 | Send a reminder twice in a day | Second reminder is refused |
| 8.7 | Request money from your own number | Refused with a clear message |
| 8.8 | Splits tab | Each person with their share and status; Remind / Cancel per person while open |

## 9. Activity, statements, notifications, profile
| # | Do this | Expect |
|---|---|---|
| 9.1 | Activity: search, filter by Sent/Received, open a transaction | Receipt with timeline; Share works |
| 9.2 | Accounts → statement → download CSV and PDF | Files open and totals match |
| 9.3 | Notifications: filter tabs, mark all read | The count and "Mark these read" follow the tab; other tabs stay unread; the bell dot clears when all are read |
| 9.7 | Change email: wait for "Resend code" and tap it | A new code without asking for the PIN again; a wrong code keeps the sandbox code visible |
| 9.8 | Change PIN: enter a wrong current PIN | Refused right away, before choosing a new PIN |
| 9.9 | Privacy → Request a copy of my data, twice | One request; the second tap shows the same reference |
| 9.4 | Profile: change address, password and PIN | Each asks to confirm and shows success |
| 9.5 | Profile → Security → devices; sign out another device | That device is signed out |
| 9.6 | Averon AI: ask "How much did I spend this month?" | Answer uses your real numbers |

## 10. Back office (staff)
| # | Do this | Expect |
|---|---|---|
| 10.1 | Sign in as maker; search "0917" in Customers | Linus is found |
| 10.2 | Open Linus → Change status of Savings to Frozen | "Request sent"; nothing changes yet |
| 10.3 | As maker, open Approvals | Your own request shows "Your request" with no Approve button |
| 10.4 | Sign in as checker; approve it | Account is frozen; Linus is notified; audit log shows both actions |
| 10.5 | Request a fee change; checker rejects it | Fee stays the same |
| 10.6 | Run reconciliation | New row: Balanced |
| 10.7 | Sign in as viewer-level or maker; open Audit log | Only checker and above can see it |
| 10.8 | Window 1280 px wide, then a phone: look at the tab bar | Every tab is visible (tabs wrap to a second row); as checker "Audit log" is there too |
| 10.9 | Transactions: look at a received payment, interest, a time-deposit placement and a bill payment | Reverse / Refund only on outgoing payments that can take them; a partly refunded payment shows only Refund with "₱… left to refund" |
| 10.10 | Customer → Change limit: per transaction above the channel maximum or above the daily limit | Refused with a message, by the page and by the server |
| 10.11 | Change status to Frozen with internal reason "test note" and no customer message; approve | The customer's account screen shows the standard frozen text, never "test note"; the back office shows both |
| 10.12 | Click Reverse twice quickly, or open a form and press Esc, then open another | Only one form at a time; Esc / Cancel close it and focus returns to the button |
| 10.13 | Stop the server and reload /admin while signed in | An error message with "Try again", not a blank page |
| 10.14 | Tab through a table of customers; press Enter on a row | Rows take focus and Enter opens the customer |
| 10.15 | Approve a held payment whose recipient account was closed meanwhile | Message says the payment failed and the money went back; the review note says so too |

## 11. Install and devices
| # | Do this | Expect |
|---|---|---|
| 11.1 | Phone Chrome → menu → Install app / Add to Home screen | Averon icon on the home screen; opens full screen |
| 11.2 | Open the installed app offline (after one online visit) | App opens with an offline message (no balances shown); you stay signed in |
| 11.3 | Rotate the phone; try a small phone (320 px wide) | Nothing cut off or overlapping; no sideways scrolling |
| 11.4 | Use only the keyboard on a computer (Tab, Enter, Esc) | Every button can be reached; focus is visible; Esc closes sheets |
| 11.5 | Open a sheet (e.g. the PIN sheet) and press Tab repeatedly; close it | Focus stays inside the sheet; after closing it is back on the button that opened it |
| 11.6 | On the amount screen and the PIN sheet, type digits, Backspace and Enter on the keyboard | They work like the on-screen pad (Enter continues on amount screens) |
| 11.7 | Ask to delete / freeze something | The confirmation starts on Cancel |
| 11.8 | With a screen reader, change screens | Only the new screen's title is read, not the whole screen |
| 11.9 | Install on an iPhone (Share → Add to Home Screen) | The Averon icon (PNG) is used |
| 11.10 | Profile → bottom of the page | Version matches `package.json` |

## 12. Start-up modes (developers)
| # | Do this | Expect |
|---|---|---|
| 12.1 | `npm start` / `npm run dev` | Starts in sandbox mode exactly as before |
| 12.2 | `node server/index.js` with no `APP_MODE` | Refuses to start and says how to set the mode |
| 12.3 | `APP_MODE=production` without `PIN_PEPPER` / `CARD_DATA_KEY` / `TOKEN_KEY` | Refuses to start, naming the missing secret |
| 12.4 | Production mode with secrets: sign-in screen, forgot password, `POST /api/sandbox/incoming` | No demo sign-in box, no code in replies, 404 |

## 13. Android app (test APK)
Needs: the PC running `npm run dev`, the phone on the same Wi-Fi, Node.js allowed through Windows Firewall
(README → Android test build). Install `averon-test.apk` from the **Test build** pre-release on GitHub.

| # | Do this | Expect |
|---|---|---|
| 13.1 | Download `averon-test.apk` on the phone, allow **Install unknown apps** for the browser, install | Installs as "Averon" with the green "A" icon (round / squircle on newer phones, no white edge) |
| 13.2 | Open it the first time | Dark launch screen, then **Connect to your server** prefilled with the build default (e.g. `http://192.168.1.10:4300`); no Back button |
| 13.3 | Tap **Test connection** with the PC server running | Green "Connected · Averon · version … · sandbox" |
| 13.4 | Change the address to a wrong one (e.g. port 4399) and test | Red "Could not connect" with a plain explanation (address, server running, same Wi-Fi, firewall); **Save** asks "Save anyway?" |
| 13.5 | Put the right address back, **Save and continue** | Splash, then the Welcome carousel; "Sandbox environment" note shows (settings came from the server) |
| 13.6 | Welcome and Sign in screens | A small **Server settings** link at the bottom (it is not there in a browser) |
| 13.7 | Sign in with `09171234567` / `Sandbox1234` (new-device code is shown on screen) | Home with balances; the status bar is dark with light icons, nothing hidden under it or the gesture bar |
| 13.8 | Send ₱1.00 to `09179876543`, confirm with PIN `147258` | Success screen; the payment shows in Activity, also in the web app on the PC for the same customer |
| 13.9 | Scan to pay (QR) | Android asks for camera permission once; after **Allow** the camera preview shows and a QR Ph code is read. **Don't allow** → a clear message, the rest of the app works |
| 13.10 | Activity / account → statement → PDF or CSV | Opens in the phone's browser from the server address |
| 13.11 | Profile → About → **Server settings** | Shows the saved address; changing it signs you out and starts again at the splash |
| 13.12 | Stop the PC server, pull to refresh | Offline / "could not reach the bank" state, no crash; start the server again and retry works |
| 13.13 | Install a newer test build over this one (next release) | Installs without uninstalling ("Update"); the saved server address is kept (Android Settings → Apps → Averon shows the new version 0.1.<n>) |
| 13.14 | In a desktop browser on http://localhost:4300 | No Server settings anywhere; everything works exactly as before |
