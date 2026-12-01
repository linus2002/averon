// Transaction history (kit reference screen 7): search, All / Received / Sent tabs, filter sheet
// (type, status, date range, account), day groups, load more, empty / no-results states.
import { route, api, S, topbar, sheet, toast } from '../app.js';
import { $, $$, icon, esc, txRow, skRows, dayLabel, emptyState } from '../kit.js';

const PAGE = 30;
const TYPE_GROUPS = [
  ['transfers', 'Transfers', ['transfer_p2p', 'transfer_instapay', 'transfer_pesonet', 'transfer_own', 'transfer_in']],
  ['bills', 'Bills', ['bill_payment']],
  ['qr', 'QR payments', ['qr_payment']],
  ['card', 'Card', ['card_purchase']],
  ['cash_in', 'Cash in', ['cash_in']],
  ['cash_out', 'Cash out', ['cash_out']],
  ['savings', 'Savings', ['savings_deposit', 'savings_withdrawal', 'time_deposit', 'time_deposit_payout']],
  // Daily interest postings are left out of the unfiltered list (one per account per day would
  // flood it); this filter shows them (audit M13).
  ['interest', 'Interest', ['interest']]
];
const STATUSES = [['', 'Any status'], ['completed', 'Completed'], ['pending', 'Pending'], ['processing', 'Processing'], ['failed', 'Failed'], ['cancelled', 'Cancelled'], ['reversed', 'Reversed']];
const RANGES = [[0, 'All time'], [7, '7 days'], [30, '30 days'], [90, '90 days']];

const blank = () => ({ q: '', direction: '', groups: [], status: '', days: 0, accountId: '' });
/** Filter state. Opened from an account (?account=), the list has its own state for that account,
 *  kept when coming back from a transaction; the bottom-nav Activity tab never inherits it (audit M10). */
const stFor = ctx => {
  const a = ctx.query.account;
  if (!a) return (S.flow.activity ??= blank());
  const by = (S.flow.activityByAcct ??= {});
  return (by[a] ??= { ...blank(), accountId: a });
};
const filterCount = f => (f.groups.length ? 1 : 0) + (f.status ? 1 : 0) + (f.days ? 1 : 0) + (f.accountId ? 1 : 0);
const isFiltered = f => !!(f.q || f.direction || filterCount(f));

function baseQuery(f) {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.direction) p.set('direction', f.direction);
  if (f.status) p.set('status', f.status);
  if (f.days) p.set('from', String(Date.now() - f.days * 864e5));
  if (f.accountId) p.set('accountId', f.accountId);
  if (!f.groups.length && !f.accountId) p.set('exclude', 'interest');
  return p;
}
/** One page of history. Several types go to the API as one comma list, paged by the server, so
 *  there is no client-side merge and no 200-row cap (audit L9). */
async function fetchPage(f, offset) {
  const types = f.groups.flatMap(g => TYPE_GROUPS.find(x => x[0] === g)?.[2] || []);
  const p = baseQuery(f);
  if (types.length) p.set('type', types.join(','));
  p.set('limit', PAGE); p.set('offset', offset);
  return api.get('/api/transactions?' + p);
}

function groupedHtml(items) {
  let out = '', day = null, open = false;
  for (const t of items) {
    const d = dayLabel(t.createdAt);
    if (d !== day) { if (open) out += '</div>'; out += `<div class="m-sec"><h4>${esc(d)}</h4></div><div class="list">`; day = d; open = true; }
    out += txRow(t);
  }
  return out + (open ? '</div>' : '');
}

route('/activity', {
  nav: 2, refreshable: true,
  title: 'Transaction history',
  async render(ctx) {
    const f = stFor(ctx);
    ctx.f = f;
    const [accounts, page] = await Promise.all([api.get('/api/accounts'), fetchPage(f, 0)]);
    ctx.accounts = accounts;
    ctx.items = page.items; ctx.hasMore = page.hasMore;
    const n = filterCount(f);
    return `${topbar('Transaction history', { right: `<button class="ib" id="filterBtn" aria-label="Filters${n ? `, ${n} active` : ''}">${icon('i-sliders')}<span class="count" id="filterCount" style="position:absolute;top:-4px;right:-4px"${n ? '' : ' hidden'}>${n}</span></button>` })}
      <label class="field"><span class="sr-only">Search transactions</span><div class="input-wrap">${icon('i-search')}<input class="input input-pill has-suffix" id="q" type="text" enterkeyhint="search" placeholder="Search name, reference or note" value="${esc(f.q)}" autocomplete="off" maxlength="40"${ctx.query.search === '1' ? ' autofocus' : ''}><span class="suffix"><button type="button" class="ib ib-xs ib-plain" id="qClear" aria-label="Clear search"${f.q ? '' : ' hidden'}>${icon('i-x')}</button></span></div></label>
      <div class="grid grid-2" style="gap:8px;margin-top:10px">
        <button class="mini" style="cursor:pointer;color:inherit;text-align:left" data-go="/insights"><span class="sq">${icon('i-pie')}</span><div><div class="lb">Spending</div><div style="font-size:14px;font-weight:500">Insights</div></div></button>
        <button class="mini" style="cursor:pointer;color:inherit;text-align:left" data-go="/accounts"><span class="sq">${icon('i-receipt')}</span><div><div class="lb">By account</div><div style="font-size:14px;font-weight:500">Statements</div></div></button>
      </div>
      <div class="segmented" id="dirTabs" role="tablist" style="margin-top:12px">${[['', 'All'], ['in', 'Received'], ['out', 'Sent']].map(([v, l]) => `<button role="tab" aria-selected="${f.direction === v}" class="${f.direction === v ? 'is-active' : ''}" data-dir="${v}">${l}</button>`).join('')}</div>
      <div id="actList" aria-live="polite">${listHtml(ctx)}</div>`;
  },
  mount(ctx) {
    const f = ctx.f;
    const host = $('#actList', ctx.el);
    let seq = 0, timer = null;
    const paint = () => {
      host.innerHTML = listHtml(ctx);
      const n = filterCount(f), c = $('#filterCount', ctx.el);
      c.textContent = n; c.hidden = !n;
      $('#filterBtn', ctx.el).setAttribute('aria-label', `Filters${n ? `, ${n} active` : ''}`);
    };
    const reload = async () => {
      const my = ++seq;
      host.innerHTML = `<div class="list" style="margin-top:14px">${skRows(5)}</div>`;
      try {
        const p = await fetchPage(f, 0);
        if (my !== seq) return;
        ctx.items = p.items; ctx.hasMore = p.hasMore; paint();
      } catch (e) {
        if (my !== seq) return;
        host.innerHTML = `<div style="margin-top:24px">${emptyState({ il: 'ml-error', title: "Couldn't load transactions", text: e.message, action: '<button class="btn btn-dark btn-sm" id="listRetry">Try again</button>' })}</div>`;
      }
    };
    ctx.reload = reload;
    const q = $('#q', ctx.el), qClear = $('#qClear', ctx.el);
    q.addEventListener('input', () => {
      qClear.hidden = !q.value;
      clearTimeout(timer);
      timer = setTimeout(() => { const v = q.value.trim(); if (v === f.q) return; f.q = v; reload(); }, 300);
    });
    q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); f.q = q.value.trim(); reload(); q.blur(); } });
    qClear.onclick = () => { q.value = ''; qClear.hidden = true; clearTimeout(timer); if (f.q) { f.q = ''; reload(); } q.focus(); };
    $('#dirTabs', ctx.el).onclick = e => {
      const b = e.target.closest('[data-dir]'); if (!b || b.classList.contains('is-active')) return;
      $$('[data-dir]', ctx.el).forEach(x => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-selected', x === b); });
      f.direction = b.dataset.dir; reload();
    };
    host.addEventListener('click', async e => {
      if (e.target.closest('#listRetry')) return reload();
      if (e.target.closest('#clearFilters')) {
        Object.assign(f, blank(), ctx.query.account ? { accountId: ctx.query.account } : {}); q.value = ''; qClear.hidden = true;
        $$('[data-dir]', ctx.el).forEach(x => { x.classList.toggle('is-active', x.dataset.dir === ''); x.setAttribute('aria-selected', x.dataset.dir === ''); });
        return reload();
      }
      const more = e.target.closest('#loadMore');
      if (more) {
        more.disabled = true; more.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>Loading';
        const my = seq;
        try {
          const p = await fetchPage(f, ctx.items.length);
          if (my !== seq) return;
          const seen = new Set(ctx.items.map(t => t.id));
          ctx.items = ctx.items.concat(p.items.filter(t => !seen.has(t.id))); ctx.hasMore = p.hasMore; paint();
        } catch (err) { toast(err.message, 'neg'); more.disabled = false; more.textContent = 'Load more'; }
      }
    });
    $('#filterBtn', ctx.el).onclick = () => openFilters(ctx, f, () => reload());
  }
});

function listHtml(ctx) {
  const f = ctx.f;
  if (!ctx.items.length) {
    return `<div style="margin-top:24px">${isFiltered(f)
      ? emptyState({ il: 'ml-no-results', title: 'No matching transactions', text: f.q ? `Nothing matches "${f.q}" with these filters.` : 'Try a different tab or fewer filters.', action: '<button class="btn btn-dark btn-sm" id="clearFilters">Clear filters</button>' })
      : emptyState({ il: 'ml-no-activity', title: 'No transactions yet', text: 'Money you send, receive and spend will show up here.', action: '<button class="btn btn-lime btn-sm" data-go="/cash-in">Add money</button>' })}</div>`;
  }
  return groupedHtml(ctx.items) + (ctx.hasMore ? '<button class="btn btn-dark btn-block" id="loadMore" style="margin-top:14px">Load more</button>' : `<p class="faint" style="font-size:11px;text-align:center;margin-top:14px">${ctx.items.length} transaction${ctx.items.length > 1 ? 's' : ''}</p>`);
}

function openFilters(ctx, f, apply) {
  const d = { groups: [...f.groups], status: f.status, days: f.days, accountId: f.accountId };
  const chip = (attr, v, l, on) => `<button type="button" class="chip${on ? ' is-selected' : ''}" data-${attr}="${esc(v)}" aria-pressed="${on}">${esc(l)}</button>`;
  const body = () => `<div class="row" style="margin-bottom:14px"><span style="font-size:16px;font-weight:500">Filters</span><button class="btn btn-ghost btn-xs ml-auto" id="fReset">Reset</button></div>
    <div class="stack gap-12" style="max-height:56vh;overflow-y:auto">
      <div class="field"><span class="field-label">Type</span><div class="row gap-6 wrap">${TYPE_GROUPS.map(g => chip('g', g[0], g[1], d.groups.includes(g[0]))).join('')}</div></div>
      <div class="field"><span class="field-label">Status</span><div class="row gap-6 wrap">${STATUSES.map(s => chip('s', s[0], s[1], d.status === s[0])).join('')}</div></div>
      <div class="field"><span class="field-label">Date</span><div class="row gap-6 wrap">${RANGES.map(r => chip('r', r[0], r[1], d.days === r[0])).join('')}</div></div>
      <label class="field"><span class="field-label">Account</span><select class="input" id="fAcct"><option value="">All accounts</option>${ctx.accounts.map(a => `<option value="${esc(a.id)}"${d.accountId === a.id ? ' selected' : ''}>${esc(a.nickname)} · ${esc(String(a.number).slice(-4))}</option>`).join('')}</select></label>
    </div>
    <div class="grid grid-2" style="gap:8px;margin-top:16px"><button class="btn btn-dark" id="fCancel">Cancel</button><button class="btn btn-lime" id="fApply">Show results</button></div>`;
  const s = sheet(body());
  const wire = () => {
    $('#fCancel', s.el).onclick = () => s.close();
    $('#fReset', s.el).onclick = () => { d.groups = []; d.status = ''; d.days = 0; d.accountId = ''; s.el.innerHTML = body(); wire(); };
    $('#fAcct', s.el).onchange = e => { d.accountId = e.target.value; };
    $('#fApply', s.el).onclick = () => { Object.assign(f, d); s.close(); apply(); };
    s.el.onclick = e => {
      const g = e.target.closest('[data-g]'), st2 = e.target.closest('[data-s]'), r = e.target.closest('[data-r]');
      if (g) { const v = g.dataset.g; d.groups = d.groups.includes(v) ? d.groups.filter(x => x !== v) : [...d.groups, v]; g.classList.toggle('is-selected'); g.setAttribute('aria-pressed', d.groups.includes(v)); }
      if (st2) { d.status = st2.dataset.s; $$('[data-s]', s.el).forEach(x => { x.classList.toggle('is-selected', x === st2); x.setAttribute('aria-pressed', x === st2); }); }
      if (r) { d.days = +r.dataset.r; $$('[data-r]', s.el).forEach(x => { x.classList.toggle('is-selected', x === r); x.setAttribute('aria-pressed', x === r); }); }
    };
  };
  wire();
}
