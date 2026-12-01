// Account management engine: account creation, unique account numbers (with check digit),
// ownership, status / restrictions and lifecycle. Balances come from the ledger engine.
import { one, all, insert, update } from '../db/index.js';
import { id, now, forbidden, notFound, AppError } from '../lib/util.js';
import { createLedgerAccount, balance, available, heldAmount } from './ledger.js';
import { config } from '../config.js';
import { randomInt } from 'node:crypto';

function accountNumber() {
  for (;;) {
    const body = '1001' + String(randomInt(0, 1e8)).padStart(8, '0');
    // mod-10 weighted check digit
    const check = (10 - ([...body].reduce((s, c, i) => s + +c * (i % 2 ? 3 : 1), 0) % 10)) % 10;
    const n = body + check;
    if (!one('SELECT 1 FROM bank_accounts WHERE account_number = ?', n)) return n;
  }
}
export const validAccountNumber = n => /^\d{13}$/.test(n) && (10 - ([...n.slice(0, 12)].reduce((s, c, i) => s + +c * (i % 2 ? 3 : 1), 0) % 10)) % 10 === +n[12];

export function openAccount(userId, type, nickname, { primary = false } = {}) {
  const number = accountNumber();
  const ledgerId = createLedgerAccount('CUST:' + number, `Customer deposit ${number}`);
  const row = {
    id: id('acc_'), user_id: userId, account_number: number, type, nickname, currency: config.currency,
    status: 'active', ledger_account_id: ledgerId, is_primary: primary ? 1 : 0,
    interest_rate_bps: type === 'checking' ? 0 : config.savings.rateBps, opened_at: now()
  };
  insert('bank_accounts', row);
  return row;
}

export function view(acc) {
  if (!acc) return null;
  return {
    id: acc.id, number: acc.account_number, type: acc.type, nickname: acc.nickname, currency: acc.currency,
    // The staff reason (restriction_reason) never reaches the customer: they get status_message, set
    // from the back office's optional "message to the customer" or a fixed text per status (audit H17).
    status: acc.status, statusMessage: customerStatusMessage(acc), primary: !!acc.is_primary,
    interestRateBps: acc.interest_rate_bps, openedAt: acc.opened_at,
    currentMinor: balance(acc.ledger_account_id), availableMinor: available(acc.ledger_account_id), heldMinor: heldAmount(acc.ledger_account_id)
  };
}

/** Fixed customer-facing text per status, used when staff gave no message for the customer. */
export const STATUS_MESSAGES = {
  frozen: 'This account is frozen: no money can go in or out. Contact support for details.',
  restricted: 'Outgoing payments from this account are paused. Contact support for details.',
  closing: 'This account is being closed.',
  closed: 'This account is closed.'
};
const customerStatusMessage = acc => acc.status === 'active' ? null
  : acc.status_message || (String(acc.restriction_reason || '').startsWith('Time deposit:') ? acc.restriction_reason : STATUS_MESSAGES[acc.status] || null);
/** Back-office view: adds the internal reason staff recorded. */
export const staffView = acc => acc && { ...view(acc), restrictionReason: acc.restriction_reason };

export const listAccounts = (userId, { includeClosed = false } = {}) =>
  all(`SELECT * FROM bank_accounts WHERE user_id = ? ${includeClosed ? '' : "AND status != 'closed'"} ORDER BY is_primary DESC, opened_at`, userId).map(view);

/** Ownership check: every account-scoped API call goes through this. */
export function owned(userId, accountId) {
  const acc = one('SELECT * FROM bank_accounts WHERE id = ?', accountId);
  if (!acc) throw notFound('Account');
  if (acc.user_id !== userId) throw forbidden();
  return acc;
}
export const primaryAccount = userId => one("SELECT * FROM bank_accounts WHERE user_id = ? AND is_primary = 1 AND status != 'closed'", userId);
export const byNumber = n => one('SELECT * FROM bank_accounts WHERE account_number = ?', n);

export function assertCanDebit(acc) {
  if (acc.status === 'frozen') throw new AppError(423, 'account_frozen', 'This account is frozen. Contact support to unfreeze it.');
  if (acc.status === 'restricted') throw new AppError(423, 'account_restricted', 'This account has a restriction on outgoing payments.');
  if (acc.status === 'closing' || acc.status === 'closed') throw new AppError(423, 'account_closed', 'This account is closed or closing.');
}
export function assertCanCredit(acc) {
  if (acc.status === 'closed') throw new AppError(423, 'account_closed', 'The receiving account is closed.');
  if (one("SELECT 1 FROM time_deposits WHERE account_id = ? AND status = 'active'", acc.id)) throw new AppError(423, 'time_deposit_locked', 'A time deposit cannot be topped up. Open a new one instead.');
}

/** reason: internal note for staff; message: what the customer sees (null = the fixed text). */
export function setStatus(accountId, status, reason = null, message = null) {
  update('bank_accounts', accountId, { status, restriction_reason: reason, status_message: status === 'active' ? null : message, ...(status === 'closed' ? { closed_at: now() } : {}) });
}
