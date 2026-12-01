// Reporting & analytics engine: spending by category, monthly trends, financial summaries,
// budgets, account statements (CSV / printable HTML) and reconciliation reports.
import { one, all, insert, run } from '../db/index.js';
import { id, now, bad, fmt, maskAcct } from '../lib/util.js';
import { owned } from './accounts.js';
import { balance, trialBalance } from './ledger.js';
import { config } from '../config.js';

export const CATEGORIES = {
  food: { name: 'Food & dining', icon: 'i-cart', color: 'violet' }, shopping: { name: 'Shopping', icon: 'i-cart', color: 'orange' },
  bills: { name: 'Bills & utilities', icon: 'i-receipt', color: 'amber' }, transport: { name: 'Transport', icon: 'i-globe', color: 'blue' },
  transfer: { name: 'Transfers', icon: 'i-send', color: 'cyan' }, cash_out: { name: 'Cash out', icon: 'i-cash-out', color: 'red' },
  savings: { name: 'Savings', icon: 'i-target', color: 'lime' }, entertainment: { name: 'Entertainment', icon: 'i-play', color: 'cyan' },
  health: { name: 'Health', icon: 'i-shield', color: 'green' }, other: { name: 'Other', icon: 'i-more-sq', color: '' }
};
const monthRange = (y, m) => [new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime()];
const SPEND = "direction = 'debit' AND status = 'completed' AND category NOT IN ('savings')";

export function spending(userId, { year, month } = {}) {
  const d = new Date(); const y = year ?? d.getFullYear(), m = month ?? d.getMonth();
  const [a, b] = monthRange(y, m);
  const [pa, pb] = monthRange(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1);
  const rows = all(`SELECT category, SUM(amount_minor + fee_minor) s, COUNT(*) n FROM transactions WHERE user_id = ? AND ${SPEND} AND created_at >= ? AND created_at < ? GROUP BY category ORDER BY s DESC`, userId, a, b);
  const total = rows.reduce((s, r) => s + r.s, 0);
  const prev = one(`SELECT COALESCE(SUM(amount_minor + fee_minor),0) s FROM transactions WHERE user_id = ? AND ${SPEND} AND created_at >= ? AND created_at < ?`, userId, pa, pb).s;
  const income = one(`SELECT COALESCE(SUM(amount_minor - fee_minor),0) s FROM transactions WHERE user_id = ? AND direction = 'credit' AND status = 'completed' AND type NOT IN ('savings_withdrawal') AND created_at >= ? AND created_at < ?`, userId, a, b).s;
  const budgets = Object.fromEntries(all('SELECT category, monthly_limit_minor l FROM budgets WHERE user_id = ?', userId).map(r => [r.category, r.l]));
  const merchants = all(`SELECT counterparty_name name, SUM(amount_minor) s, COUNT(*) n FROM transactions WHERE user_id = ? AND ${SPEND} AND created_at >= ? AND created_at < ? GROUP BY counterparty_name ORDER BY s DESC LIMIT 6`, userId, a, b);
  return {
    year: y, month: m, totalMinor: total, previousMinor: prev, incomeMinor: income,
    changePct: prev ? Math.round((total - prev) / prev * 1000) / 10 : null,
    categories: rows.map(r => ({ code: r.category, ...(CATEGORIES[r.category] || CATEGORIES.other), amountMinor: r.s, count: r.n, pct: total ? Math.round(r.s / total * 100) : 0, budgetMinor: budgets[r.category] || null })),
    topMerchants: merchants.map(r => ({ name: r.name, amountMinor: r.s, count: r.n }))
  };
}

export function monthly(userId, months = 6) {
  const out = [];
  const d = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const dt = new Date(d.getFullYear(), d.getMonth() - i, 1);
    const [a, b] = monthRange(dt.getFullYear(), dt.getMonth());
    const s = one(`SELECT COALESCE(SUM(CASE WHEN ${SPEND} THEN amount_minor + fee_minor END),0) spent,
      COALESCE(SUM(CASE WHEN direction = 'credit' AND status = 'completed' AND type NOT IN ('savings_withdrawal') THEN amount_minor - fee_minor END),0) income
      FROM transactions WHERE user_id = ? AND created_at >= ? AND created_at < ?`, userId, a, b);
    out.push({ label: dt.toLocaleString('en-US', { month: 'short' }), year: dt.getFullYear(), month: dt.getMonth(), spentMinor: s.spent, incomeMinor: s.income, netMinor: s.income - s.spent });
  }
  return out;
}

export function budgets(userId) {
  const s = spending(userId);
  return all('SELECT * FROM budgets WHERE user_id = ? ORDER BY category', userId).map(b => {
    const used = s.categories.find(c => c.code === b.category)?.amountMinor || 0;
    return { id: b.id, category: b.category, ...(CATEGORIES[b.category] || CATEGORIES.other), limitMinor: b.monthly_limit_minor, usedMinor: used, pct: Math.round(used / b.monthly_limit_minor * 100) };
  });
}
export function setBudget(userId, category, limitMinor) {
  if (!CATEGORIES[category]) throw bad('category', 'Choose a category.');
  if (!limitMinor) { run('DELETE FROM budgets WHERE user_id = ? AND category = ?', userId, category); return; }
  if (!Number.isSafeInteger(limitMinor) || limitMinor < 10_000) throw bad('limit', 'Budgets start at ₱100.');
  run('INSERT INTO budgets (id, user_id, category, monthly_limit_minor) VALUES (?,?,?,?) ON CONFLICT(user_id, category) DO UPDATE SET monthly_limit_minor = excluded.monthly_limit_minor', id('bg_'), userId, category, limitMinor);
}

/** Statement for an account and calendar month, with running balance derived from the ledger. */
export function statement(userId, accountId, y, m) {
  const acc = owned(userId, accountId);
  const [a, b] = monthRange(y, m);
  const lines = all(`SELECT je.created_at, je.description, t.reference, t.counterparty_name, t.type,
      SUM(CASE WHEN lp.direction = 'credit' THEN lp.amount_minor ELSE -lp.amount_minor END) delta
    FROM ledger_postings lp JOIN journal_entries je ON je.id = lp.journal_entry_id LEFT JOIN transactions t ON t.id = je.transaction_id
    WHERE lp.ledger_account_id = ? AND je.created_at < ? GROUP BY je.id ORDER BY je.created_at`, acc.ledger_account_id, b);
  let opening = 0; const items = [];
  for (const l of lines) {
    if (l.created_at < a) { opening += l.delta; continue; }
    items.push({ date: l.created_at, reference: l.reference || '', description: l.counterparty_name ? `${l.type.replace(/_/g, ' ')} · ${l.counterparty_name}` : l.description, amountMinor: l.delta });
  }
  let bal = opening; for (const i of items) { bal += i.amountMinor; i.balanceMinor = bal; }
  const p = one('SELECT first_name, last_name, address_line, city, province FROM customer_profiles WHERE user_id = ?', userId);
  return {
    account: { nickname: acc.nickname, number: acc.account_number, type: acc.type }, holder: p ? `${p.first_name} ${p.last_name}` : '', address: p ? [p.address_line, p.city, p.province].filter(Boolean).join(', ') : '',
    period: { year: y, month: m, from: a, to: b - 1 }, openingMinor: opening, closingMinor: bal,
    creditsMinor: items.filter(i => i.amountMinor > 0).reduce((s, i) => s + i.amountMinor, 0), debitsMinor: -items.filter(i => i.amountMinor < 0).reduce((s, i) => s + i.amountMinor, 0),
    items
  };
}
/** Spreadsheet formula guard (audit P5): a text cell starting with = + - @ tab or CR is prefixed with
 *  an apostrophe so Excel / Sheets show it as text instead of running it. Plain numbers (negative
 *  amounts) are left as numbers. */
export const csvCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function statementCsv(st) {
  const esc = csvCell;
  const rows = [['Date', 'Reference', 'Description', 'Amount (PHP)', 'Balance (PHP)'], ['', '', 'Opening balance', '', (st.openingMinor / 100).toFixed(2)],
    ...st.items.map(i => [new Date(i.date).toISOString().slice(0, 10), i.reference, i.description, (i.amountMinor / 100).toFixed(2), (i.balanceMinor / 100).toFixed(2)]),
    ['', '', 'Closing balance', '', (st.closingMinor / 100).toFixed(2)]];
  return rows.map(r => r.map(esc).join(',')).join('\r\n');
}
/** Printable statement. Its only script (print button + print dialog on open) carries the
 *  per-response nonce that the CSP allows; no inline script runs without it (audit P5). */
export function statementHtml(st, { nonce = '' } = {}) {
  const e = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mon = new Date(st.period.year, st.period.month, 1).toLocaleString('en-PH', { month: 'long', year: 'numeric' });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${config.brandName} statement · ${e(mon)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600&display=swap" rel="stylesheet">
<style>body{font-family:Poppins,system-ui,sans-serif;font-size:12px;color:#0b0d0c;margin:32px}h1{font-size:20px;font-weight:500;margin:0}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #e3e6e2}th{font-weight:500;color:#6b736d}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}.meta{color:#6b736d;margin-top:4px}.sum{display:flex;gap:28px;margin-top:16px}.sum b{display:block;font-size:15px;font-weight:500}#print{float:right;font:inherit;font-size:12px;padding:7px 14px;border:1px solid #e3e6e2;border-radius:999px;background:#fff;color:#0b0d0c;cursor:pointer}@media print{body{margin:12mm}#print{display:none}}</style></head><body>
${nonce ? '<button type="button" id="print">Print or save as PDF</button>' : ''}<h1>${config.brandName} account statement</h1><div class="meta">${e(mon)} · ${e(st.account.nickname)} · ${e(maskAcct(st.account.number))}</div>
<div class="meta">${e(st.holder)}${st.address ? ' · ' + e(st.address) : ''}</div>
<div class="sum"><div>Opening balance<b>${fmt(st.openingMinor)}</b></div><div>Money in<b>${fmt(st.creditsMinor)}</b></div><div>Money out<b>${fmt(st.debitsMinor)}</b></div><div>Closing balance<b>${fmt(st.closingMinor)}</b></div></div>
<table><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="n">Amount</th><th class="n">Balance</th></tr></thead><tbody>
${st.items.map(i => `<tr><td>${new Date(i.date).toLocaleDateString('en-PH')}</td><td>${e(i.reference)}</td><td>${e(i.description)}</td><td class="n">${fmt(i.amountMinor)}</td><td class="n">${fmt(i.balanceMinor)}</td></tr>`).join('') || '<tr><td colspan="5">No transactions this month.</td></tr>'}
</tbody></table><p class="meta" style="margin-top:20px">${config.sandbox ? 'Sandbox statement for testing only. Not an official bank document.' : 'Generated electronically.'}</p>${nonce ? `<script nonce="${e(nonce)}">document.getElementById('print').onclick=()=>window.print();window.onload=()=>setTimeout(()=>window.print(),300)</script>` : ''}</body></html>`;
}

/** Reconciliation: ledger trial balance + every customer account vs. its postings and holds. */
export function reconcile(scope = 'daily') {
  const tb = trialBalance();
  const mismatches = [...tb.unbalanced.map(u => ({ type: 'unbalanced_entry', entry: u.journal_entry_id, diff: u.diff }))];
  for (const h of all("SELECT h.id, h.transaction_id, t.status FROM holds h JOIN transactions t ON t.id = h.transaction_id WHERE h.status = 'active' AND t.status IN ('completed','failed','cancelled','reversed')"))
    mismatches.push({ type: 'orphan_hold', hold: h.id, transaction: h.transaction_id, txStatus: h.status });
  for (const t of all("SELECT t.id, t.reference FROM transactions t WHERE t.status = 'completed' AND t.direction = 'debit' AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.transaction_id = t.id)"))
    mismatches.push({ type: 'completed_without_posting', transaction: t.id, reference: t.reference });
  for (const a of all("SELECT id, account_number, ledger_account_id FROM bank_accounts WHERE status != 'closed'"))
    if (balance(a.ledger_account_id) < 0) mismatches.push({ type: 'negative_balance', account: a.account_number });
  const rec = { id: id('rc_'), scope, total_debits: tb.debits, total_credits: tb.credits, balanced: tb.balanced && !mismatches.length ? 1 : 0, mismatches: JSON.stringify(mismatches), run_at: now() };
  insert('reconciliation_records', rec);
  return { ...rec, mismatches };
}
