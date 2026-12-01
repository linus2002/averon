// LUX kit behaviours, ported from design/mobile-bank-ui-kit.html <script> with the same markup
// and class names (toast, bottom nav, transaction rows, keypad, swipe-to-confirm, month bars,
// donut, skeleton rows, illustrations). Only data plumbing is added.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const icon = (id, cls = 'ic') => `<svg class="${cls}"><use href="#${id}"/></svg>`;
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ----- money & dates (PHP, integer centavos) ------------------------------------------------
const fmtN = (n, d = 2) => Math.abs(n).toLocaleString('en-PH', { minimumFractionDigits: d, maximumFractionDigits: d });
/** ₱1,234.56 */
export const peso = (minor, d = 2) => (minor < 0 ? '-' : '') + '₱' + fmtN(minor / 100, d);
/** kit hero balance: ₱175,850<span class="dec">.11</span> */
export const balHtml = minor => { const s = peso(minor); const i = s.lastIndexOf('.'); return `${s.slice(0, i)}<span class="dec">${s.slice(i)}</span>`; };
/** kit row amount: "+250.98 PHP" */
export const amtText = (minor, sign = true) => (sign ? (minor > 0 ? '+' : minor < 0 ? '-' : '') : '') + fmtN(minor / 100) + ' PHP';
export const compact = minor => { const v = Math.abs(minor / 100); return (minor < 0 ? '-' : '') + '₱' + (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e4 ? (v / 1e3).toFixed(1) + 'K' : fmtN(v, 0)); };
const pad = n => String(n).padStart(2, '0');
/** kit time · date: "13:33:44 · 2026-10-15" (returns [time, date]) */
export const tparts = t => { const d = new Date(t); return [`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`]; };
export const meta = t => { const [a, b] = tparts(t); return `${a}<i></i>${b}`; };
export const dayLabel = t => { const d = new Date(t), n = new Date(); const y = new Date(n); y.setDate(n.getDate() - 1); return d.toDateString() === n.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' }); };
export const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

// ----- toast (kit) ------------------------------------------------------------------------
const tIcons = { pos: 'i-check', neg: 'i-x', lime: 'i-sparkle', neu: 'i-info' };
export function toast(msg, type = 'neu') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = `<span class="t-ico">${icon(tIcons[type] || 'i-info')}</span><span style="flex:1">${esc(msg)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('is-leaving'); setTimeout(() => el.remove(), 250); }, 3200);
}
export async function copy(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label, 'lime'); } catch { toast(text); }
}

// ----- status bar (kit chrome, live clock) ---------------------------------------------------
export const statusInner = t => `<span>${t}</span><svg width="66" height="12" viewBox="0 0 66 12" fill="#fff" aria-hidden="true"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="6" width="3" height="6" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/><path d="M27 3.6a10 10 0 0 1 13 0l-1.5 1.6a7.8 7.8 0 0 0-10 0zM29.8 6.5a6 6 0 0 1 7.4 0L33.5 10.5z"/><rect x="46.5" y="1" width="16" height="10" rx="3" fill="none" stroke="#fff" stroke-opacity=".5"/><rect x="48.5" y="3" width="12" height="6" rx="1.5"/><rect x="63.5" y="4.5" width="1.5" height="3" rx=".7" fill-opacity=".5"/></svg>`;

// ----- bottom nav (kit markup) --------------------------------------------------------------
export const NAV = [['i-home', 'Home', '/home'], ['i-card', 'Cards', '/cards'], ['i-chart', 'Activity', '/activity'], ['i-user', 'Profile', '/profile']];
export const bnavHtml = active => `<nav class="bnav"><div class="bnav-bar">${NAV.map((n, i) => `<button class="bn${i === active ? ' is-active' : ''}" aria-label="${n[1]}"${i === active ? ' aria-current="page"' : ''} data-go="${n[2]}" data-tab><span class="bi">${icon(n[0])}</span><span class="bl">${n[1]}</span></button>`).join('')}</div><button class="fab" aria-label="Ask Averon AI" data-go="/assistant">${icon('i-sparkle')}</button></nav>`;

// ----- transaction rows (kit .txn) ----------------------------------------------------------
const TX_ICON = {
  transfer_p2p: ['i-send', 'red soft-red'], transfer_instapay: ['i-cash-out', 'red soft-red'], transfer_pesonet: ['i-bank', 'blue'], transfer_own: ['i-swap', 'amber'],
  transfer_in: ['i-cash-in', 'green soft-green'], bill_payment: ['i-receipt', 'violet'], qr_payment: ['i-scan', 'cyan'], card_purchase: ['i-card', 'orange'],
  cash_in: ['i-cash-in', 'green soft-green'], cash_out: ['i-cash-out', 'red soft-red'], savings_deposit: ['i-target', 'lime'], savings_withdrawal: ['i-target', 'lime'],
  interest: ['i-trend-up', 'lime'], refund: ['i-refresh', 'green'], reversal: ['i-refresh', 'green'],
  time_deposit: ['i-lock', 'amber'], time_deposit_payout: ['i-lock', 'amber'], mobile_load: ['i-phone', 'violet'], cashback: ['i-gift', 'lime']
};
export const STATUS_LABEL = { initiated: 'Initiated', pending: 'Pending', authorized: 'Authorized', processing: 'Processing', completed: null, failed: 'Failed', cancelled: 'Cancelled', reversed: 'Reversed', refunded: 'Refunded' };
export const TYPE_LABEL = { transfer_p2p: 'Sent', transfer_instapay: 'InstaPay', transfer_pesonet: 'PESONet', transfer_own: 'Own transfer', transfer_in: 'Received', bill_payment: 'Bills', qr_payment: 'QR payment', card_purchase: 'Card', cash_in: 'Cash in', cash_out: 'Cash out', savings_deposit: 'Savings', savings_withdrawal: 'Savings', interest: 'Interest', refund: 'Refund', reversal: 'Reversal', time_deposit: 'Time deposit', time_deposit_payout: 'Time deposit', mobile_load: 'Load', cashback: 'Cashback' };
export function txSigned(t) {
  if (t.direction === 'credit') return t.amountMinor - (t.type === 'interest' ? t.feeMinor : 0);
  return -(t.amountMinor + t.feeMinor);
}
export function txRow(t) {
  const [ic, c] = TX_ICON[t.type] || ['i-wallet', ''];
  const signed = txSigned(t);
  const failed = ['failed', 'cancelled'].includes(t.status);
  const st = STATUS_LABEL[t.status];
  const label = st || (t.direction === 'credit' ? 'Received' : TYPE_LABEL[t.type] || 'Sent');
  const amtCls = failed ? '' : signed > 0 ? 'pos' : 'neg';
  return `<div class="txn" role="button" tabindex="0" data-go="/tx/${esc(t.id)}" data-type="${t.direction === 'credit' ? 'received' : 'sent'}"><span class="tile ${c}">${icon(ic)}</span><div class="txn-main"><div class="txn-name">${esc(t.counterpartyName || TYPE_LABEL[t.type] || 'Transaction')}</div><div class="txn-meta">${meta(t.createdAt)}</div></div><div class="txn-end"><div class="amt ${amtCls} num"${failed ? ' style="text-decoration:line-through;color:var(--text-3)"' : ''}>${amtText(signed)}</div><div class="txn-meta">${st ? `<span style="color:var(${t.status === 'failed' ? '--red-400' : t.status === 'completed' ? '--text-3' : '--amber-500'})">${label}</span>` : label}</div></div></div>`;
}
export const skRows = (n = 3) => Array.from({ length: n }, () => `<div class="txn" style="cursor:default"><div class="sk" style="width:38px;height:38px;border-radius:12px"></div><div style="flex:1" class="stack gap-6"><div class="sk" style="height:10px;width:60%"></div><div class="sk" style="height:8px;width:40%"></div></div><div class="sk" style="width:54px;height:12px"></div></div>`).join('');

// ----- keypad (kit) ---------------------------------------------------------------------------
/** onEnter: what Enter on a physical keyboard does (default: the enabled primary button next to the pad). */
export function keypad(host, onKey, { bio = true, dot = false, onEnter = null } = {}) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', dot ? '.' : 'bio', '0', 'del'];
  host.innerHTML = keys.map(k => k === 'bio' ? (bio ? `<button class="key plain lime" data-k="bio" aria-label="Use biometrics">${icon('i-fingerprint', 'ic ic-lg')}</button>` : '<span></span>')
    : k === 'del' ? `<button class="key plain" data-k="del" aria-label="Delete">${icon('i-delete', 'ic ic-lg')}</button>`
    : k === '.' ? `<button class="key plain num" data-k="." aria-label="Decimal point">.</button>` : `<button class="key num" data-k="${k}">${k}</button>`).join('');
  host.addEventListener('click', e => { const b = e.target.closest('.key'); if (b) onKey(b.dataset.k); });
  // Physical keyboard (audit L39): digits, "." / ",", Backspace / Delete and Enter work while this pad
  // is on screen and not covered by a sheet or dialog, unless a text field has the focus.
  const onKeyDown = e => {
    if (!host.isConnected) { document.removeEventListener('keydown', onKeyDown); return; }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || host.offsetParent === null) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (host.closest('#sheet') ? !host.closest('#sheet.is-open') || $('#dialog.is-open') : $('#sheet.is-open, #dialog.is-open')) return;
    let k = null;
    if (/^[0-9]$/.test(e.key)) k = e.key;
    else if (e.key === 'Backspace' || e.key === 'Delete') k = 'del';
    else if (dot && (e.key === '.' || e.key === ',')) k = '.';
    else if (e.key === 'Enter') {
      if (e.target.closest?.('button, a, [role="button"]')) return; // Enter on a focused button presses that button
      const scope = host.closest('#sheetBody') || document;
      // Amount pads continue with their primary button; PIN pads submit on the 6th digit by themselves.
      const primary = onEnter || !dot ? null : $$('.btn-lime:not([disabled])', scope).find(b => b.offsetParent !== null);
      if (onEnter || primary) { e.preventDefault(); onEnter ? onEnter() : primary.click(); }
      return;
    }
    if (k === null) return;
    e.preventDefault();
    onKey(k);
  };
  document.addEventListener('keydown', onKeyDown);
}

// ----- swipe to confirm (kit) ----------------------------------------------------------------
export function makeSwipe(el, done) {
  const knob = $('.knob', el), fill = $('.fill', el), lbl = $('.lbl', el), orig = lbl.textContent;
  let startX = 0, x = 0, dragging = false;
  const max = () => el.clientWidth - knob.offsetWidth - 12;
  const set = v => { x = Math.max(0, Math.min(max(), v)); knob.style.transform = `translateX(${x}px)`; fill.style.width = (x + 60) + 'px'; lbl.style.opacity = 1 - x / max(); };
  knob.addEventListener('pointerdown', e => { if (el.classList.contains('is-done')) return; dragging = true; startX = e.clientX - x; knob.classList.add('dragging'); knob.setPointerCapture(e.pointerId); });
  knob.addEventListener('pointermove', e => dragging && set(e.clientX - startX));
  knob.addEventListener('pointerup', () => {
    if (!dragging) return; dragging = false; knob.classList.remove('dragging');
    if (x > max() * .85) { set(max()); el.classList.add('is-done'); lbl.textContent = 'Confirmed'; lbl.style.opacity = 1; knob.innerHTML = icon('i-check'); done(reset); }
    else set(0);
  });
  // keyboard / assistive alternative to dragging
  el.tabIndex = 0; el.setAttribute('role', 'button'); el.setAttribute('aria-label', orig);
  el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !el.classList.contains('is-done')) { e.preventDefault(); set(max()); el.classList.add('is-done'); lbl.textContent = 'Confirmed'; lbl.style.opacity = 1; knob.innerHTML = icon('i-check'); done(reset); } });
  function reset() { el.classList.remove('is-done'); lbl.textContent = orig; knob.innerHTML = icon('i-hand'); set(0); }
}
export const swipeHtml = (label, id = '') => `<div class="swipe"${id ? ` id="${id}"` : ''}><span class="fill"></span><span class="knob">${icon('i-hand')}</span><span class="lbl">${esc(label)}</span><span class="end">${icon('i-chevrons-right')}</span></div>`;

// ----- striped month bars (kit) ----------------------------------------------------------------
export function monthBars(host, data, onPick, active = data.length - 1) {
  host.innerHTML = data.map((m, i) => `<button class="sbar${i === active ? ' is-active' : ''}" data-i="${i}" aria-label="${esc(m[0])}"><i style="height:${Math.max(4, m[1])}%"></i>${esc(m[0])}</button>`).join('');
  host.addEventListener('click', e => { const b = e.target.closest('.sbar'); if (!b) return; $$('.sbar', host).forEach(x => x.classList.toggle('is-active', x === b)); onPick && onPick(data[+b.dataset.i], +b.dataset.i); });
}

// ----- donut (kit) ---------------------------------------------------------------------------
export function donut(svg, data) {
  const total = data.reduce((s, d) => s + d[1], 0) || 1;
  const r = 52, C = 2 * Math.PI * r; let off = 0, s = `<circle cx="70" cy="70" r="${r}" fill="none" stroke="#212522" stroke-width="14"/>`;
  data.forEach(d => { const len = d[1] / total * C; s += `<circle cx="70" cy="70" r="${r}" fill="none" stroke="${d[2]}" stroke-width="14" stroke-linecap="round" stroke-dasharray="${Math.max(0, len - 14)} ${C}" stroke-dashoffset="${-off - 7}"/>`; off += len; });
  svg.innerHTML = s;
}
/** Kit category colors (tile color classes -> token values) for charts. */
export const COLOR_VAR = { violet: '#9b7bff', orange: '#f7931a', amber: '#f3ba2f', blue: '#5b8cff', cyan: '#2fd6c8', red: '#ff7070', lime: '#b8f03c', green: '#4ade6b', '': '#a2aaa4' };

// ----- illustrations (kit) --------------------------------------------------------------------
let ILS = {};
export async function loadKitAssets() {
  const [sprite, ils] = await Promise.all([fetch('/kit/sprite.svg.html').then(r => r.text()), fetch('/kit/illustrations.json').then(r => r.json())]);
  $('#spriteHost').innerHTML = sprite;
  ILS = ils;
}
export const il = (name, style = '') => (ILS[name] || '').replace('<svg class="il"', `<svg class="il"${style ? ` style="${style}"` : ''}`);
export const emptyState = ({ il: name = 'ml-no-activity', title, text = '', action = '' }) => `<div class="empty">${il(name)}<div class="empty-title">${esc(title)}</div>${text ? `<p class="empty-text">${esc(text)}</p>` : ''}${action}</div>`;
