// Request money & split a bill: incoming requests to pay or decline, sent requests (remind,
// cancel), bill splits with progress, a request form and a split form with an equal-share preview.
import { route, api, S, go, topbar, toast, authorize, dialog, sheet } from '../app.js';
import { $, $$, icon, esc, peso, initials, emptyState } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

const parseMoney = s => {
  const v = String(s ?? '').replace(/[,\s₱]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  const [w, f = ''] = v.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};
const ago = t => { const d = Math.round((Date.now() - t) / 864e5); return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago`; };
// "Expires today" only within the last 24 hours; before that, whole days left (audit L36).
const left = t => { const ms = t - Date.now(); if (ms <= 0) return 'Expiring'; if (ms < 864e5) return ms < 3600e3 ? 'Expires within the hour' : `Expires in ${Math.ceil(ms / 3600e3)} h`; const d = Math.ceil(ms / 864e5); return `${d} day${d > 1 ? 's' : ''} left`; };
const ST = { open: ['tag-warn', 'Waiting'], paid: ['tag-pos', 'Paid'], declined: ['tag-neg', 'Declined'], cancelled: ['tag-neu', 'Cancelled'], expired: ['tag-neu', 'Expired'] };
const AV = ['', 'v', 'o', 'c'];
const avCls = s => AV[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];

const reqRow = (r, actions = '') => `<div class="m-card" style="padding:14px">
  <div class="row gap-10"><span class="avatar ${avCls(r.person)}">${esc(initials(r.person))}</span><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${esc(r.direction === 'incoming' ? `${r.person} requests` : `You requested from ${r.person}`)}</div><div class="faint" style="font-size:11px">${esc(r.note || (r.split ? r.split.title : 'No note'))} · ${ago(r.createdAt)}</div></div>
    <div style="text-align:right"><div class="num" style="font-size:15px;font-weight:500">${peso(r.amountMinor)}</div><span class="tag ${ST[r.status][0]}" style="height:20px;font-size:10px">${r.status === 'open' ? left(r.expiresAt) : ST[r.status][1]}</span></div></div>
  ${actions}</div>`;

/** One person of a split: share, status and (while open) Remind / Cancel (audit M22). */
const splitPerson = r => `<div class="txn" style="cursor:default;flex-wrap:wrap"><span class="avatar ${avCls(r.person)}">${esc(initials(r.person))}</span><div class="txn-main"><div class="txn-name">${esc(r.person)}</div><div class="txn-meta num">${peso(r.amountMinor)}</div></div>
  <div class="txn-end"><span class="tag ${ST[r.status][0]}" style="height:20px;font-size:10px">${esc(r.status === 'open' ? left(r.expiresAt) : ST[r.status][1])}</span></div>
  ${r.status === 'open' && !r.transactionId ? `<div class="row gap-8" style="width:100%;margin-top:8px"><button class="btn btn-dark btn-xs" style="flex:1" data-remind="${esc(r.id)}">Remind</button><button class="btn btn-danger btn-xs" style="flex:1" data-cancel="${esc(r.id)}">Cancel</button></div>` : ''}</div>`;
// ----- hub ------------------------------------------------------------------------------------
route('/requests', {
  title: 'Request & split', refreshable: true,
  async render(ctx) {
    const d = await api.get('/api/requests');
    const tab = ['pay', 'sent', 'splits'].includes(ctx.query.tab) ? ctx.query.tab : (d.openIncoming ? 'pay' : 'sent');
    const openIn = d.incoming.filter(r => r.status === 'open'), pastIn = d.incoming.filter(r => r.status !== 'open');
    const body = tab === 'pay'
      ? (openIn.length ? `<div class="stack gap-8">${openIn.map(r => reqRow(r, `<div class="row gap-8" style="margin-top:12px"><button class="btn btn-dark btn-sm" style="flex:1" data-decline="${esc(r.id)}">Decline</button><button class="btn btn-green btn-sm" style="flex:1" data-pay="${esc(r.id)}">Pay ${peso(r.amountMinor)}</button></div>`)).join('')}</div>`
        : emptyState({ il: 'ml-no-alerts', title: 'Nothing to pay', text: 'When someone requests money from you, it shows up here.' }))
        + (pastIn.length ? `<div class="m-sec"><h4>Earlier</h4></div><div class="stack gap-8">${pastIn.slice(0, 10).map(r => reqRow(r, r.transactionId ? `<button class="chip" style="margin-top:10px;height:28px" data-go="/tx/${esc(r.transactionId)}">${icon('i-receipt', 'ic ic-sm')}Receipt</button>` : '')).join('')}</div>` : '')
      : tab === 'sent'
        ? (d.outgoing.length ? `<div class="stack gap-8">${d.outgoing.map(r => reqRow(r, r.status === 'open' ? `<div class="row gap-8" style="margin-top:12px"><button class="btn btn-dark btn-sm" style="flex:1" data-remind="${esc(r.id)}">Remind</button><button class="btn btn-danger btn-sm" style="flex:1" data-cancel="${esc(r.id)}">Cancel</button></div>` : '')).join('')}</div>`
          : emptyState({ il: 'ml-no-activity', title: 'No requests sent', text: 'Ask a friend to pay you back. They get a notification and can pay in one tap.', action: '<button class="btn btn-lime btn-sm" data-go="/requests/new">Request money</button>' }))
        : (d.splits.length ? `<div class="stack gap-8">${d.splits.map(s => `<div class="m-card" style="padding:14px"><div class="row gap-10"><span class="tile green soft-green">${icon('i-pie')}</span><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${esc(s.title)}</div><div class="faint" style="font-size:11px">${peso(s.totalMinor)} total · ${ago(s.createdAt)}${s.ownShareMinor ? ` · your share ${peso(s.ownShareMinor)}` : ''}</div></div><span class="tag ${s.paid === s.people ? 'tag-pos' : 'tag-warn'}">${s.paid} of ${s.people} paid</span></div>
            <div class="num" style="font-size:13px;margin-top:10px">${peso(s.collectedMinor)} collected</div>
            <div class="progress striped" style="margin-top:8px" role="progressbar" aria-valuemin="0" aria-valuemax="${esc(s.people)}" aria-valuenow="${esc(s.paid)}" aria-label="People who paid"><i style="width:${Math.round(s.paid / s.people * 100)}%"></i></div>
            ${(s.requests || []).length ? `<div class="list" style="margin-top:10px">${s.requests.map(splitPerson).join('')}</div>` : ''}</div>`).join('')}</div>`
          : emptyState({ il: 'ml-empty-portfolio', title: 'No splits yet', text: 'Split dinner, rent or a trip. Everyone gets a request for their share.', action: '<button class="btn btn-lime btn-sm" data-go="/requests/split">Split a bill</button>' }));
    return `${topbar('Request & split')}
      <div class="grid grid-2" style="gap:8px"><button class="mini" data-go="/requests/new" style="color:inherit;cursor:pointer;text-align:left"><span class="sq">${icon('i-receive')}</span><div><div class="v" style="font-size:14px">Request</div><div class="lb">From one person</div></div></button>
        <button class="mini" data-go="/requests/split" style="color:inherit;cursor:pointer;text-align:left"><span class="sq">${icon('i-pie')}</span><div><div class="v" style="font-size:14px">Split a bill</div><div class="lb">Share a total</div></div></button></div>
      <div class="segmented subtle" style="margin-top:14px"><button class="${tab === 'pay' ? 'is-active' : ''}" data-go="/requests?tab=pay" data-replace>To pay${d.openIncoming ? ` (${d.openIncoming})` : ''}</button><button class="${tab === 'sent' ? 'is-active' : ''}" data-go="/requests?tab=sent" data-replace>Sent</button><button class="${tab === 'splits' ? 'is-active' : ''}" data-go="/requests?tab=splits" data-replace>Splits</button></div>
      <div style="margin-top:12px">${body}</div>`;
  },
  mount(ctx) {
    ctx.el.addEventListener('click', async e => {
      const p = e.target.closest('[data-pay]'), dcl = e.target.closest('[data-decline]'), c = e.target.closest('[data-cancel]'), rm = e.target.closest('[data-remind]');
      try {
        if (dcl) { if (!await dialog({ title: 'Decline this request?', text: 'They will be told you declined. No money moves.', confirm: 'Decline', cancel: 'Keep' })) return; await api.post(`/api/requests/${dcl.dataset.decline}/decline`); toast('Request declined', 'pos'); ctx.refresh(); }
        if (c) { if (!await dialog({ title: 'Cancel this request?', text: 'They will no longer be able to pay it.', confirm: 'Cancel request', cancel: 'Keep' })) return; await api.post(`/api/requests/${c.dataset.cancel}/cancel`); toast('Request cancelled', 'pos'); ctx.refresh(); }
        if (rm) { rm.disabled = true; try { await api.post(`/api/requests/${rm.dataset.remind}/remind`); toast('Reminder sent', 'pos'); } finally { if (rm.isConnected) rm.disabled = false; } }
        if (p) await payFlow(p.dataset.pay);
      } catch (err) { toast(err.message, 'neg'); }
    });
  }
});

async function payFlow(id) {
  const [d, accounts] = await Promise.all([api.get('/api/requests'), api.get('/api/accounts')]);
  const r = d.incoming.find(x => x.id === id);
  if (!r) return;
  const usable = accounts.filter(a => a.type !== 'goal' && a.status === 'active');
  const s = sheet(`<div style="font-size:16px;font-weight:500">Pay ${esc(r.person)}</div><div class="faint" style="font-size:12px;margin:4px 0 12px">${esc(r.note || r.split?.title || 'Payment request')}</div>
    <div class="num" style="font-size:30px;font-weight:500;text-align:center">${peso(r.amountMinor)}</div>
    <label class="field" style="margin-top:12px"><span class="field-label">Pay from</span><select class="input" id="payFrom">${usable.map(a => `<option value="${esc(a.id)}">${esc(a.nickname)} · ${peso(a.availableMinor)}</option>`).join('')}</select></label>
    <button class="btn btn-green btn-block btn-lg" style="margin-top:14px" id="payGo">Pay with PIN</button>`);
  const key = newKey('rq');
  $('#payGo', s.el).onclick = async () => {
    const accountId = $('#payFrom', s.el).value;
    try {
      const tx = await authorize({ title: `Pay ${peso(r.amountMinor)}`, subtitle: `to ${r.person} · enter your PIN`, processing: 'Paying the request' },
        auth => api.post(`/api/requests/${r.id}/pay`, { accountId, ...auth }, { idem: key }));
      if (!tx) return;
      S.cache.dash = null;
      showResult(tx, { title: 'Request paid', doneTo: '/requests?tab=pay' });
    } catch (e) { toast(e.message, 'neg'); }
  };
}

// ----- one request ----------------------------------------------------------------------------
const personField = (name, label = 'Mobile or account number') => `<label class="field" data-f="${name}"><span class="field-label">${label}</span><div class="input-wrap">${icon('i-user')}<input class="input num" name="${name}" inputmode="tel" placeholder="09XX XXX XXXX" autocomplete="off"></div><span class="field-help" hidden></span></label>`;
const fieldErr = (f, msg) => { f.classList.toggle('is-error', !!msg); const h = $('.field-help', f); h.hidden = !msg; h.textContent = msg || ''; };

route('/requests/new', {
  title: 'Request money',
  render() {
    return `${topbar('Request money')}
      <form id="rqForm" class="stack gap-12" novalidate>
        ${personField('who', 'From (mobile or account number)')}
        <div id="whoOk" hidden></div>
        <label class="field" data-f="amount"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-wallet')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help" hidden></span></label>
        <label class="field"><span class="field-label">What is it for? (optional)</span><input class="input" name="note" maxlength="60" placeholder="e.g. Concert tickets"></label>
        <div class="alert info">${icon('i-info')}<div>They get a notification and can pay or decline. The request expires after 7 days.</div></div>
        <button class="btn btn-lime btn-block btn-lg">Send request</button>
      </form>`;
  },
  mount(ctx) {
    const f = $('#rqForm', ctx.el); let who = null;
    const check = async () => {
      const v = f.elements.who.value.trim(); who = null; $('#whoOk', f).hidden = true;
      if (!/^(09\d{9}|\+639\d{9}|\d{13})$/.test(v.replace(/[\s-]/g, ''))) return;
      try { const r = await api.post('/api/requests/check', { who: v }); who = v; $('#whoOk', f).innerHTML = `<div class="sum-row"><span class="avatar ${avCls(r.name)}">${esc(initials(r.name))}</span><div class="txn-main"><div class="txn-name">${esc(r.name)}</div><div class="txn-meta">Customer found</div></div><span class="tag tag-pos">Found</span></div>`; $('#whoOk', f).hidden = false; fieldErr($('[data-f=who]', f), ''); }
      catch (e) { fieldErr($('[data-f=who]', f), e.message); }
    };
    f.elements.who.addEventListener('change', check);
    f.elements.who.addEventListener('input', () => { fieldErr($('[data-f=who]', f), ''); if (/^(09\d{9}|\d{13})$/.test(f.elements.who.value.replace(/[\s-]/g, ''))) check(); });
    f.onsubmit = async e => {
      e.preventDefault();
      const amt = parseMoney(f.elements.amount.value);
      if (!who) { await check(); if (!who) return fieldErr($('[data-f=who]', f), $('[data-f=who] .field-help', f).textContent || 'Enter their mobile or account number.'); }
      if (!amt || amt < 100) return fieldErr($('[data-f=amount]', f), 'Request at least ₱1.00.');
      try { await api.post('/api/requests', { who, amount: (amt / 100).toFixed(2), note: f.elements.note.value.trim() }); toast('Request sent', 'pos'); go('/requests?tab=sent', { replace: true }); }
      catch (err) { toast(err.message, 'neg'); }
    };
  }
});

// ----- split a bill -----------------------------------------------------------------------------
route('/requests/split', {
  title: 'Split a bill',
  render() {
    return `${topbar('Split a bill')}
      <form id="spForm" class="stack gap-12" novalidate>
        <label class="field" data-f="title"><span class="field-label">What is the bill?</span><input class="input" name="title" maxlength="40" placeholder="e.g. Dinner at Mama's"><span class="field-help" hidden></span></label>
        <label class="field" data-f="amount"><span class="field-label">Total</span><div class="input-wrap">${icon('i-receipt')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help" hidden></span></label>
        <div class="field"><span class="field-label">People to split with</span><div class="stack gap-8" id="people"></div>
          <button type="button" class="chip" id="addP" style="align-self:flex-start;margin-top:4px">${icon('i-plus', 'ic ic-sm')}Add person</button></div>
        <label class="switch lime" style="justify-content:space-between"><span>Include my share</span><input type="checkbox" name="me" checked><span class="track"></span></label>
        <div class="group-list" id="preview" aria-live="polite"></div>
        <button class="btn btn-lime btn-block btn-lg">Send requests</button>
      </form>`;
  },
  mount(ctx) {
    const f = $('#spForm', ctx.el), host = $('#people', f);
    const names = new Map();
    const add = () => {
      if ($$('[data-person]', host).length >= 10) return toast('Split with up to 10 people.', 'neg');
      const row = document.createElement('div'); row.className = 'row gap-8'; row.dataset.person = '';
      row.innerHTML = `<div class="input-wrap" style="flex:1">${icon('i-user')}<input class="input num" inputmode="tel" placeholder="09XX XXX XXXX or account no." aria-label="Mobile or account number"></div><span class="faint" style="font-size:11px;min-width:56px" data-name></span><button type="button" class="ib ib-sm ib-plain" aria-label="Remove person">${icon('i-x')}</button>`;
      host.appendChild(row);
      const inp = $('input', row);
      inp.addEventListener('change', async () => {
        const v = inp.value.trim(); const lbl = $('[data-name]', row);
        names.delete(row); lbl.textContent = '';
        if (!v) return paint();
        try { const r = await api.post('/api/requests/check', { who: v }); names.set(row, r.name); lbl.textContent = r.name; lbl.style.color = ''; }
        catch (e) { lbl.textContent = 'Not found'; lbl.style.color = 'var(--red-400)'; toast(e.message, 'neg'); }
        paint();
      });
      $('button', row).onclick = () => { names.delete(row); row.remove(); paint(); };
      inp.focus();
    };
    const paint = () => {
      const total = parseMoney(f.elements.amount.value) || 0, me = f.elements.me.checked;
      const people = [...names.values()], n = people.length + (me ? 1 : 0);
      if (!total || !people.length) { $('#preview', f).innerHTML = `<div class="setting"><span class="tile green soft-green">${icon('i-pie')}</span><div style="flex:1"><div class="t">Equal split</div><div class="s">Enter the total and add people to see each share</div></div></div>`; return; }
      const share = Math.floor(total / n), rest = total - share * n;
      $('#preview', f).innerHTML = (me ? `<div class="setting"><div style="flex:1" class="t">You</div><span class="num">${peso(share + rest)}</span></div>` : '') + people.map((p, i) => `<div class="setting"><div style="flex:1" class="t">${esc(p)}</div><span class="num">${peso(share + (!me && i === 0 ? rest : 0))}</span></div>`).join('');
    };
    $('#addP', f).onclick = add;
    f.elements.amount.addEventListener('input', paint); f.elements.me.addEventListener('change', paint);
    add(); paint();
    f.onsubmit = async e => {
      e.preventDefault();
      const title = f.elements.title.value.trim(), total = parseMoney(f.elements.amount.value);
      if (!title) return fieldErr($('[data-f=title]', f), 'Name the bill.');
      if (!total) return fieldErr($('[data-f=amount]', f), 'Enter the total.');
      const people = $$('[data-person]', host).map(r => $('input', r).value.trim()).filter(Boolean);
      if (!people.length) return toast('Add at least one person.', 'neg');
      if ($$('[data-person]', host).some(r => $('input', r).value.trim() && !names.has(r))) return toast('Check the people marked "Not found".', 'neg');
      try {
        const r = await api.post('/api/requests/split', { title, amount: (total / 100).toFixed(2), people, includeMe: f.elements.me.checked });
        toast(`Sent ${r.requests.length} request${r.requests.length > 1 ? 's' : ''}`, 'pos'); go('/requests?tab=splits', { replace: true });
      } catch (err) { toast(err.message, 'neg'); }
    };
  }
});
