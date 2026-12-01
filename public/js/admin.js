// Averon back office: staff console for the admin API (server/api/admin.js).
// Hash router, role-aware actions (viewer < maker < checker < superadmin) and maker-checker:
// sensitive actions are *requested* here and only run after a different checker approves them.
import { $, $$, icon, esc, toast, peso, tparts, loadKitAssets, il } from './kit.js';

const RANK = { viewer: 0, maker: 1, checker: 2, superadmin: 3 };
const S = { me: null, admins: {} };
const can = role => S.me && RANK[S.me.role] >= RANK[role];

// ----- API --------------------------------------------------------------------------------------
const tok = {
  get: () => { try { return sessionStorage.getItem('lux.admin'); } catch { return null; } },
  set: v => { try { v ? sessionStorage.setItem('lux.admin', v) : sessionStorage.removeItem('lux.admin'); } catch {} }
};
class ApiErr extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
async function call(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (tok.get()) headers.authorization = 'Bearer ' + tok.get();
  let res;
  try { res = await fetch('/admin/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new ApiErr(0, 'offline', 'Could not reach the server. Check that it is running.'); }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const e = data?.error || {};
  if (res.status === 401 && path !== '/login') { tok.set(null); S.me = null; go('/login'); }
  throw new ApiErr(res.status, e.code || 'error', e.message || 'Something went wrong.');
}
const get = p => call('GET', p), post = (p, b = {}) => call('POST', p, b);

// ----- formatting -------------------------------------------------------------------------------
const when = t => { if (!t) return '—'; const [a, b] = tparts(t); return `<span class="nowrap">${b}</span> <span class="faint nowrap">${a.slice(0, 5)}</span>`; };
const TONE = {
  active: 'pos', completed: 'pos', approved: 'pos', resolved: 'pos', balanced: 'pos', approve: 'pos', low: 'pos',
  pending: 'warn', processing: 'warn', authorized: 'warn', open: 'warn', in_progress: 'info', manual_review: 'warn', review: 'warn', restricted: 'warn', closing: 'warn', medium: 'warn',
  failed: 'neg', rejected: 'neg', frozen: 'neg', reject: 'neg', cancelled: 'neu', reversed: 'neu', refunded: 'neu', closed: 'neu', high: 'neg', locked: 'neg'
};
const tag = (v, label) => v == null ? '<span class="faint">—</span>' : `<span class="tag tag-${TONE[v] || 'neu'}">${esc(label || String(v).replace(/_/g, ' '))}</span>`;
const nameOf = c => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;
const adminName = id => id ? esc(S.admins[id]?.email || id) : '<span class="faint">—</span>';
const ACTION_LABEL = { restrict_account: 'Change account status', reverse_transaction: 'Reverse transaction', refund_transaction: 'Refund transaction', set_fee: 'Change fee', set_customer_limit: 'Change customer limit' };
const CH_LABEL = { lux: 'Averon to Averon', own: 'Own accounts', instapay: 'InstaPay', pesonet: 'PESONet', qr: 'QR Ph', bills: 'Bills', card: 'Card', cash_out: 'Cash out', cash_in_bank: 'Cash in (bank)', cash_in_otc: 'Cash in (over the counter)', cash_out_bank: 'Cash out (bank)', cash_out_otc: 'Cash out (over the counter)' };
// A row that opens something is a keyboard stop too (Tab, then Enter; L38).
const rowLink = attrs => /\bdata-go=/.test(attrs) ? `${attrs} tabindex="0" role="link"` : attrs;
const table = (cols, rows, rowAttrs = () => '') => rows.length
  ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr>${cols.map(c => `<th class="${c.cls || ''}">${esc(c.h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr ${rowLink(rowAttrs(r))}>${cols.map(c => `<td class="${c.cls || ''}">${c.v(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : `<div class="empty" style="padding:24px">${il('ml-no-activity')}<div class="empty-title">Nothing here</div></div>`;
const head = (title, desc = '', right = '') => `<div class="adm-head"><div><h1 class="sec-title">${esc(title)}</h1>${desc ? `<p class="sec-desc">${esc(desc)}</p>` : ''}</div><div class="row gap-8 wrap">${right}</div></div>`;
const panel = (title, body, right = '') => `<section class="panel">${title ? `<div class="adm-panel-title"><h3>${esc(title)}</h3>${right}</div>` : ''}${body}</section>`;
const pjson = v => { if (v == null || v === '') return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return v; } };

// ----- modal form -------------------------------------------------------------------------------
/** Opens a form in a modal. fields: [{ name, label, type?, options?, value?, help?, required? }]. Resolves with values or null. */
// Only one modal at a time: opening a form first closes (resolves null) the one that is open, and
// every way out (submit, Cancel, Escape, backdrop) removes its key handler and puts focus back (H16, L39).
let closeOpenForm = null;
function form({ title, text = '', fields = [], submit = 'Submit', danger = false, focus = null }) {
  closeOpenForm?.(null);
  return new Promise(resolve => {
    const m = $('#modal'), box = $('#modalBox');
    const opener = document.activeElement;
    box.innerHTML = `<form class="stack gap-12" novalidate><h3 id="modalTitle" style="font-size:17px">${esc(title)}</h3>${text ? `<p class="muted" style="margin:0;font-size:13px">${text}</p>` : ''}
      ${fields.map(f => `<label class="field"><span class="field-label">${esc(f.label)}</span>${
        f.type === 'select' ? `<select class="input" name="${esc(f.name)}">${f.options.map(o => `<option value="${esc(o[0])}"${o[0] === f.value ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`
        : f.type === 'textarea' ? `<textarea class="input" name="${esc(f.name)}" maxlength="300">${esc(f.value || '')}</textarea>`
        : `<input class="input" name="${esc(f.name)}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.type === 'number' ? 'step="0.01" min="0" inputmode="decimal"' : ''} autocomplete="off">`
      }${f.help ? `<span class="field-help">${esc(f.help)}</span>` : ''}</label>`).join('')}
      <p class="field-help" data-err style="color:var(--red-400);margin:0" hidden></p>
      <div class="row gap-8" style="justify-content:flex-end;margin-top:4px"><button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-lime'} btn-sm">${esc(submit)}</button></div></form>`;
    m.hidden = false;
    const f = $('form', box);
    let open = true;
    const close = v => {
      if (!open) return;
      open = false; closeOpenForm = null;
      m.hidden = true; m.onclick = null;
      document.removeEventListener('keydown', keys, true);
      // Back to the button that opened it, or to the page when that button was re-rendered away.
      (opener && opener.isConnected && opener !== document.body ? opener : $('#main'))?.focus({ preventScroll: true });
      resolve(v);
    };
    closeOpenForm = close;
    // Escape closes; Tab stays inside the modal (focus trap).
    const keys = e => {
      if (e.key === 'Escape') { e.preventDefault(); close(null); return; }
      if (e.key !== 'Tab') return;
      const items = $$('input,select,textarea,button', box).filter(x => !x.disabled && x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keys, true);
    $('[data-cancel]', box).onclick = () => close(null);
    m.onclick = e => { if (e.target === m) close(null); };
    f.onsubmit = e => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      const missing = fields.find(x => x.required && !String(v[x.name] || '').trim());
      if (missing) { const er = $('[data-err]', box); er.hidden = false; er.textContent = `${missing.label} is required.`; return; }
      close(v);
    };
    // Confirmation-only forms of a destructive action start on Cancel, never on the dangerous button.
    (focus === 'cancel' || (danger && !fields.length) ? $('[data-cancel]', box) : f.querySelector('input,select,textarea') || $('[data-cancel]', box)).focus();
  });
}
/** Runs an API call and reports the outcome as a toast. Returns true on success. */
async function act(fn, ok) {
  try { await fn(); toast(ok, 'pos'); return true; } catch (e) { toast(e.message, 'neg'); return false; }
}
const requestApproval = (action, payload, reason) => act(() => post('/approvals', { action, payload, reason }), 'Request sent. A checker must approve it before it runs.');

// ----- router -----------------------------------------------------------------------------------
const NAV = [['/overview', 'Overview'], ['/customers', 'Customers'], ['/transactions', 'Transactions'], ['/reviews', 'Reviews'], ['/approvals', 'Approvals'], ['/risk', 'Risk events'], ['/tickets', 'Tickets'], ['/reconciliation', 'Reconciliation'], ['/settings', 'Fees'], ['/audit', 'Audit log', 'checker']];
const routes = [];
const route = (p, fn) => { const keys = []; routes.push({ re: new RegExp('^' + p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$'), keys, fn }); };
const parse = () => { const [path, qs = ''] = (location.hash.slice(1) || '/overview').split('?'); return { path, query: Object.fromEntries(new URLSearchParams(qs)) }; };
function go(p) { if (location.hash !== '#' + p) location.hash = p; else render(); }
window.addEventListener('hashchange', () => render());
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g && !e.target.closest('button:not([data-go]),a:not([data-go])')) { e.preventDefault(); go(g.dataset.go); }
});

let seq = 0;
async function render() {
  const n = ++seq;
  const { path, query } = parse();
  closeOpenForm?.(null);
  // A fresh <main> per render: listeners a screen's mount() added to the previous one can never
  // fire again, so clicks do not open one modal per earlier visit (H16).
  const old = $('#main'), main = old.cloneNode(false);
  old.replaceWith(main);
  const failed = e => `<div class="empty" style="margin-top:40px">${il(e.code === 'offline' ? 'ml-offline' : 'ml-error')}<div class="empty-title">${e.status === 403 ? 'Not allowed for your role' : "Couldn't load this"}</div><p class="empty-text">${esc(e.message)}</p><button class="btn btn-dark btn-sm" id="retry">${icon('i-refresh', 'ic ic-sm')}Try again</button></div>`;
  if (!tok.get() && path !== '/login') return go('/login');
  if (tok.get() && !S.me) {
    try { const me = await get('/me'); const admins = await get('/admins'); S.admins = {}; admins.forEach(a => { S.admins[a.id] = a; }); S.me = me; }
    catch (e) {
      // 401 already went to sign-in. Anything else (offline, server error) shows an error state with
      // a retry instead of a blank page (L38).
      if (n !== seq || e.status === 401) return;
      $('#top').hidden = true;
      main.innerHTML = failed(e);
      $('#retry', main).onclick = render;
      announce("Couldn't load the back office");
      return;
    }
  }
  if (path === '/login' && S.me) return go('/overview');
  chrome(path);
  let m, r;
  for (r of routes) { m = r.re.exec(path); if (m) break; }
  if (!m) return go('/overview');
  main.innerHTML = `<div class="row gap-10 muted" style="padding:40px 0"><span class="spinner"></span>Loading…</div>`;
  try {
    const html = await r.fn({ params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])), query });
    if (n !== seq) return;
    main.innerHTML = html;
    r.fn.mount?.(main, query);
    // Segmented filters say which option is on (L39).
    $$('.segmented button', main).forEach(b => b.setAttribute('aria-pressed', String(b.classList.contains('is-active'))));
    main.focus({ preventScroll: true });
    announce($('h1', main)?.textContent || 'Sign in');
  } catch (e) {
    if (n !== seq || e.status === 401) return;
    main.innerHTML = failed(e);
    $('#retry', main).onclick = render;
    announce(e.status === 403 ? 'Not allowed for your role' : "Couldn't load this");
  }
}
/** The page title is announced once per screen; <main> itself is not a live region (L39). */
function announce(text) { const a = $('#announce'); a.textContent = ''; setTimeout(() => { a.textContent = text; }, 50); }
function chrome(path) {
  const signed = !!S.me;
  $('#top').hidden = !signed;
  if (!signed) return;
  const sec = '/' + path.split('/')[1];
  $('#nav').innerHTML = NAV.filter(n => !n[2] || can(n[2])).map(([p, l]) => `<a href="#${p}" class="${p === sec ? 'is-active' : ''}"${p === sec ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('');
  $('#who').innerHTML = `<span class="muted" style="font-size:12px">${esc(S.me.email)}</span><span class="tag tag-lime no-dot">${esc(S.me.role)}</span><button class="ib ib-sm" id="logout" aria-label="Sign out" title="Sign out">${icon('i-logout')}</button>`;
  $('#logout').onclick = async () => { try { await post('/logout'); } catch {} tok.set(null); S.me = null; go('/login'); };
}

// ----- sign in ----------------------------------------------------------------------------------
// The sandbox staff sign-ins are only shown when the server says it runs in sandbox mode (P1, P3).
const login = async () => {
  const cfg = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
  return `<div class="adm-login panel"><h1 class="brand" style="margin-bottom:18px"><img class="adm-logo" src="/img/brand/icon.svg" alt="" width="30" height="30">Averon back office</h1>
  <form class="stack gap-12" id="loginForm" novalidate>
    <label class="field"><span class="field-label">Staff email</span><input class="input" name="email" type="email" autocomplete="username" required autofocus></label>
    <label class="field"><span class="field-label">Password</span><input class="input" name="password" type="password" autocomplete="current-password" required></label>
    <p class="field-help" id="loginErr" role="alert" style="color:var(--red-400);margin:0" hidden></p>
    <button class="btn btn-lime btn-block">Sign in</button>
    ${cfg.sandbox === true && cfg.demoStaffPassword !== false ? '<p class="field-help" style="margin:0">Sandbox: maker@bank.test, checker@bank.test or admin@bank.test with password AdminSandbox123.</p>' : ''}
  </form></div>`;
};
login.mount = main => {
  const f = $('#loginForm', main);
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = $('button', f); btn.disabled = true;
    try {
      const r = await post('/login', Object.fromEntries(new FormData(f)));
      tok.set(r.token); S.me = null; go('/overview');
    } catch (er) { const p = $('#loginErr'); p.hidden = false; p.textContent = er.message; btn.disabled = false; }
  };
  $('input', f).focus();
};
route('/login', login);

// ----- overview ---------------------------------------------------------------------------------
route('/overview', async () => {
  const o = await get('/overview');
  const stat = (lb, v, s, to) => `<div class="panel adm-stat"${to ? ` data-go="${to}" role="link" tabindex="0"` : ''}><span class="lb">${lb}</span><span class="v num">${v}</span><span class="s">${s}</span></div>`;
  const rc = o.lastReconciliation;
  return head('Overview', 'What needs attention across the sandbox bank today.') + `<div class="grid grid-4">
    ${stat('Customers', o.customers, `${o.active} active`, '/customers')}
    ${stat('Open compliance reviews', o.openReviews, `${o.pendingKyc} identity checks in manual review`, '/reviews')}
    ${stat('Approvals waiting', o.pendingApprovals, 'Maker-checker requests', '/approvals')}
    ${stat('Open support tickets', o.openTickets, 'Open or in progress', '/tickets')}
    ${stat('Payments, last 24 h', o.txToday.n, peso(o.txToday.v) + ' sent', '/transactions')}
    ${stat('Last reconciliation', rc ? (rc.balanced ? 'Balanced' : 'Issues') : '—', rc ? tparts(rc.run_at).reverse().join(' ') : 'Never run', '/reconciliation')}
  </div>`;
});

// ----- customers --------------------------------------------------------------------------------
const customers = async ({ query }) => {
  const rows = await get('/customers' + (query.q ? '?q=' + encodeURIComponent(query.q) : ''));
  return head('Customers', 'Search by email, last name or mobile number.') + panel('', `<form class="adm-toolbar" id="cSearch"><div class="input-wrap" style="flex:1;max-width:360px">${icon('i-search')}<input class="input" name="q" value="${esc(query.q || '')}" placeholder="Search customers" aria-label="Search customers"></div><button class="btn btn-dark btn-sm">Search</button></form>` +
    table([
      { h: 'Name', v: c => esc(nameOf(c)) }, { h: 'Email', v: c => esc(c.email) }, { h: 'Mobile', v: c => `<span class="num">${esc(c.mobile)}</span>` },
      { h: 'Status', v: c => tag(c.status) }, { h: 'Risk', v: c => tag(c.risk_rating) }, { h: 'Joined', v: c => when(c.created_at) }
    ], rows, c => `data-go="/customers/${esc(c.id)}"`));
};
customers.mount = main => { $('#cSearch', main).onsubmit = e => { e.preventDefault(); const q = new FormData(e.target).get('q').trim(); go('/customers' + (q ? '?q=' + encodeURIComponent(q) : '')); }; };
route('/customers', customers);

const txCols = (withCustomer = false) => [
  { h: 'Date', v: t => when(t.createdAt) },
  ...(withCustomer ? [{ h: 'Customer', v: t => esc(t.email) }] : []),
  { h: 'Reference', v: t => `<span class="adm-mono">${esc(t.reference)}</span>` },
  { h: 'Type', v: t => esc(String(t.type).replace(/_/g, ' ')) },
  { h: 'Counterparty', v: t => esc(t.counterpartyName || '—') },
  { h: 'Amount', cls: 'r', v: t => `<span class="num nowrap">${t.direction === 'debit' ? '-' : '+'}${peso(t.amountMinor)}</span>${t.feeMinor ? `<div class="faint" style="font-size:11px">fee ${peso(t.feeMinor)}</div>` : ''}` },
  { h: 'Status', v: t => tag(t.status) },
  ...(withCustomer ? [{ h: 'Risk', v: t => t.riskDecision ? tag(t.riskDecision, `${t.riskDecision}${t.riskScore != null ? ' · ' + t.riskScore : ''}`) : '<span class="faint">—</span>' }] : []),
  // Reverse / Refund only where the server would accept them (flags from the API; audit H15).
  { h: '', cls: 'r', v: t => can('maker') && (t.reversible || t.refundable) ? `<div class="row gap-6" style="justify-content:flex-end">${t.reversible ? `<button class="btn btn-dark btn-xs" data-reverse="${esc(t.id)}" data-ref="${esc(t.reference)}">Reverse</button>` : ''}${t.refundable ? `<button class="btn btn-dark btn-xs" data-refund="${esc(t.id)}" data-ref="${esc(t.reference)}" data-amt="${esc(t.amountMinor)}" data-left="${esc(t.refundableMinor)}">Refund</button>` : ''}</div>${t.refundable && t.refundableMinor < t.amountMinor ? `<div class="faint" style="font-size:11px;margin-top:4px">${peso(t.refundableMinor)} left to refund</div>` : ''}` : '' }
];
function wireTxActions(main) {
  main.addEventListener('click', async e => {
    const rv = e.target.closest('[data-reverse]'), rf = e.target.closest('[data-refund]');
    if (rv) {
      const v = await form({ title: 'Request a reversal', text: `Reverses transaction <span class="adm-mono">${esc(rv.dataset.ref)}</span> in full through the ledger. A checker must approve.`, fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: 'Request reversal', danger: true });
      if (v && await requestApproval('reverse_transaction', { transactionId: rv.dataset.reverse }, v.reason)) render();
    }
    if (rf) {
      const left = +rf.dataset.left;
      const v = await form({ title: 'Request a refund', text: `Refund part or all of <span class="adm-mono">${esc(rf.dataset.ref)}</span> (original ${peso(+rf.dataset.amt)}${left < +rf.dataset.amt ? `, ${peso(left)} left to refund` : ''}). A checker must approve.`, fields: [{ name: 'amount', label: 'Amount (₱)', type: 'number', value: (left / 100).toFixed(2), help: `At most ${peso(left)}`, required: true }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: 'Request refund' });
      if (v && await requestApproval('refund_transaction', { transactionId: rf.dataset.refund, amount: v.amount }, v.reason)) render();
    }
  });
}

const customer = async ({ params }) => {
  const c = await get('/customers/' + params.id);
  const p = c.profile || {};
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || c.user.email;
  const kv = rows => `<dl class="adm-kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
  const accounts = table([
    { h: 'Account', v: a => `${esc(a.nickname)}${a.primary ? ' <span class="tag tag-lime no-dot">primary</span>' : ''}<div class="adm-mono">${esc(a.number)} · ${esc(a.type)}</div>` },
    { h: 'Balance', cls: 'r', v: a => `<span class="num">${peso(a.currentMinor)}</span>${a.heldMinor ? `<div class="faint" style="font-size:11px">${peso(a.heldMinor)} held</div>` : ''}` },
    { h: 'Status', v: a => tag(a.status) + (a.restrictionReason ? `<div class="faint" style="font-size:11px">Internal: ${esc(a.restrictionReason)}</div>` : '') + (a.statusMessage ? `<div class="faint" style="font-size:11px">Customer sees: ${esc(a.statusMessage)}</div>` : '') },
    { h: '', cls: 'r', v: a => can('maker') && a.status !== 'closed' ? `<button class="btn btn-dark btn-xs" data-acct="${esc(a.id)}" data-name="${esc(a.nickname)}" data-status="${esc(a.status)}">Change status</button>` : '' }
  ], c.accounts);
  const limits = table([
    { h: 'Channel', v: l => esc(CH_LABEL[l.channel] || l.channel) },
    { h: 'Per transaction', cls: 'r', v: l => `<span class="num">${peso(l.perTxnMinor, 0)}</span>` },
    { h: 'Daily', cls: 'r', v: l => `<span class="num">${peso(l.dailyMinor, 0)}</span><div class="faint" style="font-size:11px">max ${peso(l.maxDailyMinor, 0)}</div>` },
    { h: '', cls: 'r', v: l => can('maker') ? `<button class="btn btn-dark btn-xs" data-limit="${esc(l.channel)}" data-daily="${esc(l.dailyMinor)}" data-per="${esc(l.perTxnMinor)}" data-max="${esc(l.maxDailyMinor)}" data-maxper="${esc(l.maxPerTxnMinor)}">Change</button>` : '' }
  ], c.limits || []);
  const tickets = table([{ h: 'Reference', v: t => `<span class="adm-mono">${esc(t.reference)}</span>` }, { h: 'Subject', v: t => esc(t.subject) }, { h: 'Status', v: t => tag(t.status) }, { h: 'Opened', v: t => when(t.created_at) }], c.tickets || [], () => 'data-go="/tickets"');
  return `<button class="btn btn-ghost btn-sm" data-go="/customers" style="margin-bottom:10px">${icon('i-arrow-left', 'ic ic-sm')}Customers</button>` +
    head(name, `${c.user.email} · ${c.user.mobile}`, tag(c.user.status)) +
    `<div class="grid grid-2 adm-cols">${panel('Profile', kv([
      ['Birth date', esc(p.birth_date || '—')], ['Address', esc([p.address_line, p.barangay, p.city, p.province, p.postal_code].filter(Boolean).join(', ') || '—')],
      ['Employment', esc([p.occupation, p.employer].filter(Boolean).join(' at ') || p.employment_status || '—')], ['Income', esc(p.income_band || '—')],
      ['Source of funds', esc(p.source_of_funds || '—')], ['Risk rating', tag(p.risk_rating)], ['Customer since', when(c.user.created_at)], ['Customer ID', `<span class="adm-mono">${esc(c.user.id)}</span>`]
    ]))}${panel('Identity verification', c.kyc ? kv([
      ['Status', tag(c.kyc.status)], ['ID type', esc(c.kyc.id_type)], ['ID number', esc(c.kyc.id_number_masked)],
      ['Liveness score', c.kyc.liveness_score != null ? Math.round(c.kyc.liveness_score * 100) + '%' : '—'], ['Sanctions hit', c.kyc.sanctions_hit ? tag('high', 'yes') : 'No'], ['Note', esc(c.kyc.reason || '—')]
    ]) : '<p class="muted">No verification on file.</p>')}</div>` +
    panel('Accounts', accounts) + panel('Transaction limits', limits) + panel('Recent transactions', table(txCols(), c.transactions)) + panel('Support tickets', tickets);
};
customer.mount = main => {
  wireTxActions(main);
  main.addEventListener('click', async e => {
    const a = e.target.closest('[data-acct]'), l = e.target.closest('[data-limit]');
    if (a) {
      const v = await form({ title: `Change status of ${a.dataset.name}`, text: 'The customer is notified once a checker approves. Closing requires a zero balance. The reason stays internal (approval and audit log); the customer only sees the optional message below, or a standard text for the new status.', fields: [
        { name: 'status', label: 'New status', type: 'select', value: a.dataset.status === 'active' ? 'frozen' : 'active', options: [['active', 'Active'], ['frozen', 'Frozen (no money in or out)'], ['restricted', 'Restricted'], ['closed', 'Closed']] },
        { name: 'reason', label: 'Internal reason (staff only)', type: 'textarea', required: true },
        { name: 'customerMessage', label: 'Message to the customer (optional)', type: 'textarea', help: 'Shown in the app with the new status. Leave blank for the standard text.' }], submit: 'Request change' });
      if (v && await requestApproval('restrict_account', { accountId: a.dataset.acct, status: v.status, customerMessage: v.customerMessage.trim() || undefined }, v.reason)) render();
    }
    if (l) {
      const d = l.dataset;
      const v = await form({ title: `Change ${CH_LABEL[d.limit] || d.limit} limit`, fields: [
        { name: 'daily', label: 'Daily limit (₱)', type: 'number', value: (d.daily / 100).toFixed(2), help: `Maximum ${peso(+d.max, 0)}`, required: true },
        { name: 'per', label: 'Per-transaction limit (₱)', type: 'number', value: (d.per / 100).toFixed(2), help: `Maximum ${peso(+d.maxper, 0)}`, required: true },
        { name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: 'Request change' });
      if (!v) return;
      const daily = Math.round(parseFloat(v.daily) * 100), per = Math.round(parseFloat(v.per) * 100);
      if (!(daily > 0) || !(per > 0)) return toast('Enter limits above ₱0.', 'neg');
      if (per > daily) return toast('The per-transaction limit cannot be above the daily limit.', 'neg');
      if (per > +d.maxper) return toast(`The per-transaction limit can be at most ${peso(+d.maxper, 0)}.`, 'neg');
      const userId = parse().path.split('/')[2];
      if (await requestApproval('set_customer_limit', { userId, channel: d.limit, dailyMinor: daily, perTxnMinor: per }, v.reason)) render();
    }
  });
};
route('/customers/:id', customer);

// ----- transactions -----------------------------------------------------------------------------
const STATUSES = ['', 'pending', 'processing', 'authorized', 'completed', 'failed', 'cancelled', 'reversed', 'refunded'];
const transactions = async ({ query }) => {
  const rows = await get('/transactions' + (query.status ? '?status=' + encodeURIComponent(query.status) : ''));
  return head('Transactions', 'The latest 200 transactions across all customers.') + panel('', `<div class="adm-toolbar"><label class="sr-only" for="txStatus">Status</label><select class="input" id="txStatus">${STATUSES.map(s => `<option value="${s}"${s === (query.status || '') ? ' selected' : ''}>${s ? s[0].toUpperCase() + s.slice(1) : 'All statuses'}</option>`).join('')}</select><span class="faint" style="font-size:12px">${rows.length} shown</span></div>` + table(txCols(true), rows));
};
transactions.mount = main => { $('#txStatus', main).onchange = e => go('/transactions' + (e.target.value ? '?status=' + e.target.value : '')); wireTxActions(main); };
route('/transactions', transactions);

// ----- compliance reviews -----------------------------------------------------------------------
const reviews = async () => {
  const rows = await get('/reviews');
  const open = rows.filter(r => r.status === 'open').length;
  return head('Compliance reviews', `Identity checks and held payments that need a person to decide. ${open} open.`, can('checker') ? '' : '<span class="tag tag-info no-dot">Checker role needed to decide</span>') + panel('', table([
    { h: 'Opened', v: r => when(r.created_at) },
    { h: 'Subject', v: r => `${esc(r.subject_type === 'kyc' ? 'Identity check' : r.subject_type === 'transaction' ? 'Held payment' : r.subject_type)}<div class="adm-mono">${esc(r.subject_id)}</div>` },
    { h: 'Reason', v: r => esc(r.reason) },
    { h: 'Customer', v: r => r.user_id ? `<a href="#/customers/${esc(r.user_id)}">Open</a>` : '—' },
    { h: 'Status', v: r => tag(r.status) + (r.notes ? `<div class="faint" style="font-size:11px">${esc(r.notes)}</div>` : '') },
    { h: '', cls: 'r', v: r => r.status === 'open' && can('checker') ? `<div class="row gap-6" style="justify-content:flex-end"><button class="btn btn-green btn-xs" data-decide="approve" data-id="${esc(r.id)}">Approve</button><button class="btn btn-danger btn-xs" data-decide="reject" data-id="${esc(r.id)}">Reject</button></div>` : r.decided_by ? `<span class="faint" style="font-size:11px">${adminName(r.decided_by)}</span>` : '' }
  ], rows));
};
reviews.mount = main => main.addEventListener('click', async e => {
  const b = e.target.closest('[data-decide]'); if (!b) return;
  const approve = b.dataset.decide === 'approve';
  const v = await form({ title: approve ? 'Approve this review' : 'Reject this review', text: approve ? 'Held funds are released, or the customer is verified.' : 'Held funds are returned, or the verification is declined. The note may be shown to the customer.', fields: [{ name: 'notes', label: 'Decision note', type: 'textarea', required: true }], submit: approve ? 'Approve' : 'Reject', danger: !approve });
  if (!v) return;
  try {
    const r = await post(`/reviews/${b.dataset.id}/decide`, { decision: b.dataset.decide, notes: v.notes });
    // An approved payment can still fail when it runs (audit M25): say so instead of "Approved".
    if (r.transactionStatus === 'failed') toast(`Approved, but the payment failed: ${r.failureReason || 'unknown reason'} The money was returned to the customer.`, 'neg');
    else toast(approve ? 'Approved.' : 'Rejected.', 'pos');
    render();
  } catch (er) { toast(er.message, 'neg'); }
});
route('/reviews', reviews);

// ----- maker-checker approvals ------------------------------------------------------------------
const payloadText = a => {
  const p = a.payload || {};
  switch (a.action) {
    case 'restrict_account': return `Account <span class="adm-mono">${esc(p.accountId)}</span> → ${tag(p.status)}`;
    case 'reverse_transaction': return `Transaction <span class="adm-mono">${esc(p.transactionId)}</span>`;
    case 'refund_transaction': return `${peso(p.amountMinor || 0)} on <span class="adm-mono">${esc(p.transactionId)}</span>`;
    case 'set_fee': return `${esc(CH_LABEL[p.channel] || p.channel)} → ${peso(p.feeMinor || 0)}`;
    case 'set_customer_limit': return `${esc(CH_LABEL[p.channel] || p.channel)}: daily ${peso(p.dailyMinor || 0, 0)}, per transaction ${peso(p.perTxnMinor || p.dailyMinor || 0, 0)} · <a href="#/customers/${esc(p.userId)}">customer</a>`;
    default: return `<span class="adm-mono">${esc(JSON.stringify(p))}</span>`;
  }
};
const approvals = async ({ query }) => {
  const all = await get('/approvals');
  const show = query.all ? all : all.filter(a => a.status === 'pending');
  return head('Approvals', 'Four-eyes rule: a request runs only after a checker other than the maker approves it.', `<div class="segmented inline subtle"><button class="${query.all ? '' : 'is-active'}" data-go="/approvals">Pending (${all.filter(a => a.status === 'pending').length})</button><button class="${query.all ? 'is-active' : ''}" data-go="/approvals?all=1">All</button></div>`) + panel('', table([
    { h: 'Requested', v: a => when(a.created_at) },
    { h: 'Action', v: a => esc(ACTION_LABEL[a.action] || a.action) },
    { h: 'Details', v: payloadText },
    { h: 'Reason', v: a => esc(a.reason) },
    { h: 'Maker', v: a => adminName(a.maker_id) },
    { h: 'Status', v: a => tag(a.status) + (a.status === 'failed' && a.result?.error ? `<div style="font-size:11px;color:var(--red-400)">${esc(a.result.error)}</div>` : '') + (a.checker_id ? `<div class="faint" style="font-size:11px">by ${adminName(a.checker_id)}</div>` : '') },
    { h: '', cls: 'r', v: a => a.status !== 'pending' || !can('checker') ? '' : a.maker_id === S.me.id ? '<span class="faint" style="font-size:11px">Your request</span>' : `<div class="row gap-6" style="justify-content:flex-end"><button class="btn btn-green btn-xs" data-ap="approve" data-id="${esc(a.id)}">Approve</button><button class="btn btn-danger btn-xs" data-ap="reject" data-id="${esc(a.id)}">Reject</button></div>` }
  ], show));
};
approvals.mount = main => main.addEventListener('click', async e => {
  const b = e.target.closest('[data-ap]'); if (!b) return;
  const approve = b.dataset.ap === 'approve';
  const v = await form({ title: approve ? 'Approve and run this request?' : 'Reject this request?', text: approve ? 'The action runs immediately and is recorded in the audit log.' : 'The request is closed without running.', submit: approve ? 'Approve and run' : 'Reject', danger: !approve });
  if (v && await act(() => post(`/approvals/${b.dataset.id}/decide`, { decision: b.dataset.ap }), approve ? 'Approved and done.' : 'Request rejected.')) render();
  else if (v) render();
});
route('/approvals', approvals);

// ----- risk events ------------------------------------------------------------------------------
route('/risk', async () => {
  const rows = await get('/risk-events');
  return head('Risk events', 'Fraud rules that fired on payments. Held payments appear under Reviews.') + panel('', table([
    { h: 'When', v: r => when(r.created_at) }, { h: 'Rule', v: r => esc(String(r.rule).replace(/_/g, ' ')) }, { h: 'Score', cls: 'r', v: r => `<span class="num">${r.score}</span>` },
    { h: 'Decision', v: r => tag(r.decision) },
    { h: 'Details', v: r => { const d = pjson(r.details); return d ? `<span class="adm-mono">${esc(typeof d === 'object' ? Object.entries(d).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' · ') : d)}</span>` : '—'; } },
    { h: 'Customer', v: r => r.user_id ? `<a href="#/customers/${esc(r.user_id)}">Open</a>` : '—' }
  ], rows));
});

// ----- support tickets --------------------------------------------------------------------------
const tickets = async ({ query }) => {
  const all = await get('/tickets');
  const st = query.status || 'active';
  const rows = st === 'all' ? all : st === 'active' ? all.filter(t => ['open', 'in_progress'].includes(t.status)) : all.filter(t => t.status === st);
  const seg = [['active', 'Open'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['all', 'All']];
  return head('Support tickets', 'Requests and disputes customers raised in the app.', `<div class="segmented inline subtle">${seg.map(([k, l]) => `<button class="${k === st ? 'is-active' : ''}" data-go="/tickets?status=${k}">${l}</button>`).join('')}</div>`) + panel('', table([
    { h: 'Opened', v: t => when(t.created_at) }, { h: 'Reference', v: t => `<span class="adm-mono">${esc(t.reference)}</span>` },
    { h: 'Customer', v: t => `<a href="#/customers/${esc(t.user_id)}">${esc(t.email)}</a>` },
    { h: 'Category', v: t => esc(String(t.category).replace(/_/g, ' ')) },
    { h: 'Subject', v: t => `${esc(t.subject)}<div class="faint" style="font-size:11px;max-width:360px">${esc(t.message)}</div>${t.resolution ? `<div style="font-size:11px;color:var(--green-400)">${esc(t.resolution)}</div>` : ''}` },
    { h: 'Status', v: t => tag(t.status) },
    { h: '', cls: 'r', v: t => can('maker') ? `<button class="btn btn-dark btn-xs" data-ticket="${esc(t.id)}" data-status="${esc(t.status)}" data-res="${esc(t.resolution || '')}">Update</button>` : '' }
  ], rows));
};
tickets.mount = main => main.addEventListener('click', async e => {
  const b = e.target.closest('[data-ticket]'); if (!b) return;
  const v = await form({ title: 'Update ticket', text: 'Marking it resolved notifies the customer with the resolution note.', fields: [
    { name: 'status', label: 'Status', type: 'select', value: b.dataset.status, options: [['open', 'Open'], ['in_progress', 'In progress'], ['resolved', 'Resolved'], ['closed', 'Closed']] },
    { name: 'resolution', label: 'Resolution note', type: 'textarea', value: b.dataset.res }], submit: 'Save' });
  if (!v) return;
  if (v.status === 'resolved' && !v.resolution.trim()) return toast('Add a resolution note before resolving.', 'neg');
  if (await act(() => post('/tickets/' + b.dataset.ticket, v), 'Ticket updated.')) render();
});
route('/tickets', tickets);

// ----- reconciliation & jobs --------------------------------------------------------------------
const recon = async () => {
  const rows = await get('/reconciliation');
  const right = (can('maker') ? `<button class="btn btn-lime btn-sm" id="runRecon">${icon('i-refresh', 'ic ic-sm')}Run reconciliation</button>` : '') + (can('superadmin') ? `<button class="btn btn-dark btn-sm" id="accrue">Run interest accrual</button>` : '');
  return head('Reconciliation', 'Checks that the ledger balances and that no holds, postings or balances are out of line.', right) + panel('', table([
    { h: 'Run at', v: r => when(r.run_at) }, { h: 'Scope', v: r => esc(r.scope) },
    { h: 'Debits', cls: 'r', v: r => `<span class="num">${peso(r.total_debits)}</span>` }, { h: 'Credits', cls: 'r', v: r => `<span class="num">${peso(r.total_credits)}</span>` },
    { h: 'Result', v: r => r.balanced ? tag('balanced', 'Balanced') : tag('failed', `${(r.mismatches || []).length} issue${(r.mismatches || []).length === 1 ? '' : 's'}`) },
    { h: 'Issues', v: r => (r.mismatches || []).length ? `<pre class="adm-details">${esc(r.mismatches.map(m => Object.entries(m).map(([k, x]) => `${k}: ${x}`).join(', ')).join('\n'))}</pre>` : '<span class="faint">—</span>' }
  ], rows));
};
recon.mount = main => {
  const b = $('#runRecon', main);
  if (b) b.onclick = async () => { b.disabled = true; if (await act(() => post('/reconciliation/run'), 'Reconciliation finished.')) render(); else b.disabled = false; };
  const a = $('#accrue', main);
  if (a) a.onclick = async () => {
    const v = await form({ title: 'Run interest accrual', text: 'Posts one day of savings interest (with 20% withholding tax). Each day can only be accrued once.', fields: [{ name: 'day', label: 'Day (YYYY-MM-DD, blank for today)' }], submit: 'Run' });
    if (!v) return;
    try { const r = await post('/jobs/accrue-interest', v.day ? { day: v.day } : {}); toast(`Interest accrued on ${r.accounts} account${r.accounts === 1 ? '' : 's'}.`, 'pos'); } catch (e) { toast(e.message, 'neg'); }
  };
};
route('/reconciliation', recon);

// ----- fees -------------------------------------------------------------------------------------
const settings = async () => {
  const s = await get('/settings');
  return head('Fees', 'Fee per transaction for each channel. Changes go through maker-checker.') + `<div class="grid grid-2 adm-cols">` + panel('Fee schedule', table([
    { h: 'Channel', v: f => esc(CH_LABEL[f.channel] || f.channel) },
    { h: 'Fee', cls: 'r', v: f => `<span class="num">${peso(f.feeMinor)}</span>${f.feeMinor !== f.defaultMinor ? `<div class="faint" style="font-size:11px">default ${peso(f.defaultMinor)}</div>` : ''}` },
    { h: 'Last changed', v: f => f.updated_at ? `${when(f.updated_at)}<div class="faint" style="font-size:11px">${adminName(f.updated_by)}</div>` : '<span class="faint">Default</span>' },
    { h: '', cls: 'r', v: f => can('maker') ? `<button class="btn btn-dark btn-xs" data-fee="${esc(f.channel)}" data-v="${esc(f.feeMinor)}">Change</button>` : '' }
  ], s.fees)) + panel('Default customer limits', table([
    { h: 'Channel', v: l => esc(CH_LABEL[l.channel] || l.channel) },
    { h: 'Per transaction', cls: 'r', v: l => `<span class="num">${peso(l.perTxnMinor, 0)}</span>` },
    { h: 'Daily', cls: 'r', v: l => `<span class="num">${peso(l.dailyMinor, 0)}</span>` }
  ], s.limitChannels) + `<p class="field-help" style="margin:12px 0 0">These are the maximums. Change one customer's limits from their profile.</p>`) + `</div>`;
};
settings.mount = main => main.addEventListener('click', async e => {
  const b = e.target.closest('[data-fee]'); if (!b) return;
  const v = await form({ title: `Change ${CH_LABEL[b.dataset.fee] || b.dataset.fee} fee`, fields: [{ name: 'fee', label: 'Fee (₱)', type: 'number', value: (b.dataset.v / 100).toFixed(2), help: '₱0 to ₱1,000', required: true }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: 'Request change' });
  if (!v) return;
  const fee = Math.round(parseFloat(v.fee) * 100);
  if (!(fee >= 0)) return toast('Enter a valid fee.', 'neg');
  if (await requestApproval('set_fee', { channel: b.dataset.fee, feeMinor: fee }, v.reason)) render();
});
route('/settings', settings);

// ----- audit log --------------------------------------------------------------------------------
const audit = async ({ query }) => {
  const rows = await get('/audit' + (query.actor ? '?actor=' + encodeURIComponent(query.actor) : ''));
  const staff = Object.values(S.admins);
  return head('Audit log', 'Every staff and customer action, newest first (latest 300).') + panel('', `<div class="adm-toolbar"><label class="sr-only" for="actor">Actor</label><select class="input" id="actor"><option value="">Everyone</option>${staff.map(a => `<option value="${esc(a.id)}"${a.id === query.actor ? ' selected' : ''}>${esc(a.email)}</option>`).join('')}</select></div>` + table([
    { h: 'When', v: r => when(r.created_at) },
    { h: 'Actor', v: r => r.actor_type === 'admin' ? adminName(r.actor_id) : `${esc(r.actor_type)}${r.actor_id ? ` <span class="adm-mono">${esc(r.actor_id)}</span>` : ''}` },
    { h: 'Action', v: r => esc(r.action) },
    { h: 'Target', v: r => r.target_type ? `${esc(r.target_type)} <span class="adm-mono">${esc(r.target_id || '')}</span>` : '<span class="faint">—</span>' },
    { h: 'Details', v: r => { const d = pjson(r.details); return d ? `<span class="adm-mono">${esc(typeof d === 'object' ? JSON.stringify(d) : d)}</span>` : '<span class="faint">—</span>'; } },
    { h: 'IP', v: r => `<span class="adm-mono">${esc(r.ip || '—')}</span>` }
  ], rows));
};
audit.mount = main => { $('#actor', main).onchange = e => go('/audit' + (e.target.value ? '?actor=' + e.target.value : '')); };
route('/audit', audit);

// ----- boot -------------------------------------------------------------------------------------
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-go][tabindex]')) go(e.target.dataset.go); });
loadKitAssets().catch(() => {}).finally(render);
