// Double-entry ledger engine.
// - Every money movement is a balanced journal entry (sum of debits == sum of credits).
// - Postings and journal entries are immutable (DB triggers); corrections are reversals.
// - Customer deposits are liabilities of the bank (normal balance: credit).
// - Available balance = current (posted) balance minus active holds (funds reservation).
// Balances are always derived from postings; there is no editable balance column.
import { one, all, insert, run, tx } from '../db/index.js';
import { id, now, AppError } from '../lib/util.js';

export const SYSTEM_ACCOUNTS = [
  ['SETTLEMENT', 'Settlement account at clearing bank', 'asset', 'debit'],
  ['CLEARING_INSTAPAY', 'InstaPay clearing (outbound payable)', 'liability', 'credit'],
  ['CLEARING_PESONET', 'PESONet clearing (outbound payable)', 'liability', 'credit'],
  ['CLEARING_BILLS', 'Biller remittance payable', 'liability', 'credit'],
  ['CLEARING_CARD', 'Card network settlement payable', 'liability', 'credit'],
  ['CLEARING_CASH', 'Cash agent network payable', 'liability', 'credit'],
  ['MERCHANT_PAYABLE', 'QR merchant settlement payable', 'liability', 'credit'],
  ['FEE_REVENUE', 'Fee income', 'revenue', 'credit'],
  ['INTEREST_EXPENSE', 'Interest expense on deposits', 'expense', 'debit'],
  ['REWARDS_EXPENSE', 'Customer rewards and cashback', 'expense', 'debit'],
  ['TAX_PAYABLE', 'Withholding tax payable (BIR)', 'liability', 'credit'],
  ['EQUITY', 'Capital', 'equity', 'credit']
];

export function ensureSystemAccounts() {
  for (const [code, name, type, nb] of SYSTEM_ACCOUNTS) {
    if (!one('SELECT id FROM ledger_accounts WHERE code = ?', code))
      insert('ledger_accounts', { id: id('la_'), code, name, type, normal_balance: nb, currency: 'PHP', created_at: now() });
  }
}
export const sys = code => {
  const r = one('SELECT id FROM ledger_accounts WHERE code = ?', code);
  if (!r) throw new Error('missing system ledger account ' + code);
  return r.id;
};

export function createLedgerAccount(code, name) {
  const row = { id: id('la_'), code, name, type: 'liability', normal_balance: 'credit', currency: 'PHP', created_at: now() };
  insert('ledger_accounts', row);
  return row.id;
}

/**
 * Post a balanced journal entry.
 * lines: [{ account: ledgerAccountId, debit?: minor, credit?: minor }]
 */
export function post({ transactionId = null, description, lines, reversesEntryId = null }) {
  const clean = lines.filter(l => (l.debit || 0) + (l.credit || 0) > 0);
  if (clean.length < 2) throw new Error('journal entry needs at least two lines');
  let dr = 0, cr = 0;
  for (const l of clean) {
    for (const v of [l.debit || 0, l.credit || 0]) if (!Number.isSafeInteger(v) || v < 0) throw new Error('amounts must be non-negative integer minor units');
    if (l.debit && l.credit) throw new Error('a line is either a debit or a credit');
    dr += l.debit || 0; cr += l.credit || 0;
  }
  if (dr !== cr) throw new Error(`unbalanced journal entry: debits ${dr} != credits ${cr}`);
  return tx(() => {
    const je = { id: id('je_'), transaction_id: transactionId, description, reverses_entry_id: reversesEntryId, created_at: now() };
    insert('journal_entries', je);
    for (const l of clean) insert('ledger_postings', {
      id: id('lp_'), journal_entry_id: je.id, ledger_account_id: l.account,
      direction: l.debit ? 'debit' : 'credit', amount_minor: l.debit || l.credit, created_at: je.created_at
    });
    return je.id;
  });
}

/** Mirror an entry (debits become credits) to correct it without deleting history. */
export function reverse(entryId, description) {
  const lines = all('SELECT ledger_account_id, direction, amount_minor FROM ledger_postings WHERE journal_entry_id = ?', entryId);
  if (!lines.length) throw new Error('entry not found');
  if (one('SELECT id FROM journal_entries WHERE reverses_entry_id = ?', entryId)) throw new AppError(409, 'already_reversed', 'This entry was already reversed.');
  const je = one('SELECT transaction_id FROM journal_entries WHERE id = ?', entryId);
  return post({
    transactionId: je.transaction_id, description, reversesEntryId: entryId,
    lines: lines.map(l => l.direction === 'debit' ? { account: l.ledger_account_id, credit: l.amount_minor } : { account: l.ledger_account_id, debit: l.amount_minor })
  });
}

export function balance(ledgerAccountId) {
  const r = one(`SELECT la.normal_balance nb,
      COALESCE(SUM(CASE WHEN lp.direction='credit' THEN lp.amount_minor END),0) c,
      COALESCE(SUM(CASE WHEN lp.direction='debit' THEN lp.amount_minor END),0) d
    FROM ledger_accounts la LEFT JOIN ledger_postings lp ON lp.ledger_account_id = la.id WHERE la.id = ? GROUP BY la.id`, ledgerAccountId);
  if (!r) return 0;
  return r.nb === 'credit' ? r.c - r.d : r.d - r.c;
}
export const heldAmount = ledgerAccountId =>
  one("SELECT COALESCE(SUM(amount_minor),0) s FROM holds WHERE ledger_account_id = ? AND status = 'active'", ledgerAccountId).s;
export const available = ledgerAccountId => balance(ledgerAccountId) - heldAmount(ledgerAccountId);

/** Reserve funds. Must run inside tx() together with the transaction insert. */
export function placeHold(ledgerAccountId, transactionId, amount) {
  if (available(ledgerAccountId) < amount) throw new AppError(422, 'insufficient_funds', 'Not enough available balance for this transaction.');
  insert('holds', { id: id('hd_'), ledger_account_id: ledgerAccountId, transaction_id: transactionId, amount_minor: amount, status: 'active', created_at: now() });
}
export function closeHolds(transactionId, status) {
  run("UPDATE holds SET status = ?, closed_at = ? WHERE transaction_id = ? AND status = 'active'", status, now(), transactionId);
}

/** Whole-ledger check used by reconciliation and tests. */
export function trialBalance() {
  const r = one(`SELECT COALESCE(SUM(CASE WHEN direction='debit' THEN amount_minor END),0) d, COALESCE(SUM(CASE WHEN direction='credit' THEN amount_minor END),0) c FROM ledger_postings`);
  const unbalanced = all(`SELECT journal_entry_id, SUM(CASE WHEN direction='debit' THEN amount_minor ELSE -amount_minor END) diff FROM ledger_postings GROUP BY journal_entry_id HAVING diff != 0`);
  return { debits: r.d, credits: r.c, balanced: r.d === r.c && unbalanced.length === 0, unbalanced };
}
