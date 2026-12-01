// Bills payment: categories, directory & search, saved billers, reference + amount, review,
// PIN confirmation, receipt, payment history, scheduled & recurring payments.
import { route, api, S, go, goRoot, topbar, toast, authorize, dialog, sheet } from '../app.js';
import { $, $$, icon, esc, peso, amtText, emptyState, meta, initials } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';
import { ymdManila, at8, schedActions, wireSchedActions } from './transfer.js';

const cats = async () => (S.cache.billCats ||= await api.get('/api/bills/categories'));
const catOf = async code => (await cats()).find(c => c.code === code) || { icon: 'i-receipt', color: 'violet', name: 'Bills' };
const STATUS = { completed: ['tag-pos', 'Paid'], failed: ['tag-neg', 'Failed'], pending: ['tag-warn', 'Pending'], processing: ['tag-warn', 'Processing'], refunded: ['tag-info', 'Refunded'], reversed: ['tag-info', 'Reversed'], cancelled: ['tag-neg', 'Cancelled'] };
const fieldErr = (el, name, msg) => { const f = $(`[name="${name}"]`, el)?.closest('.field'); if (!f) return toast(msg, 'neg'); f.classList.add('is-error'); let h = $('.field-help', f); if (!h) { h = document.createElement('span'); h.className = 'field-help'; f.appendChild(h); } h.textContent = msg; };
const billerRow = async b => { const c = await catOf(b.category); return `<button class="setting" data-go="/bills/pay/${esc(b.id)}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${esc(c.color)}">${icon(c.icon)}</span><div style="flex:1;min-width:0"><div class="t">${esc(b.name)}</div><div class="s">${b.feeMinor ? peso(b.feeMinor) + ' fee' : 'No fee'} · ${esc(b.referenceLabel)}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`; };

route('/bills', {
  title: 'Pay bills',
  async render() {
    const [c, saved] = await Promise.all([cats(), api.get('/api/bills/saved')]);
    return `${topbar('Pay bills', { right: `<button class="ib" aria-label="Payment history" data-go="/bills/history">${icon('i-receipt')}</button>` })}
      <form id="sf"><label class="field"><span class="sr-only">Search billers</span><div class="input-wrap">${icon('i-search')}<input class="input input-pill" name="q" placeholder="Search billers" autocomplete="off"></div></label></form>
      <div class="m-sec"><h4>Saved billers</h4>${saved.length ? '<button id="editSaved">Edit</button>' : ''}</div>
      ${saved.length ? `<div class="list">${(await Promise.all(saved.map(async s => { const k = await catOf(s.category); return `<div class="txn" role="button" tabindex="0" data-go="/bills/pay/${esc(s.billerId)}?ref=${encodeURIComponent(s.reference)}"><span class="tile ${esc(k.color)}">${icon(k.icon)}</span><div class="txn-main"><div class="txn-name">${esc(s.nickname || s.billerName)}</div><div class="txn-meta">${esc(s.billerName)}<i></i>${esc(s.reference)}</div></div><button class="ib ib-sm ib-plain" data-del="${esc(s.id)}" aria-label="Remove saved biller" hidden>${icon('i-x')}</button>${icon('i-chev-right', 'ic ic-sm faint')}</div>`; }))).join('')}</div>`
        : `<div class="faint" style="font-size:12px">Billers you save will show up here for one-tap payments.</div>`}
      <div class="m-sec"><h4>Categories</h4></div>
      <div class="grid grid-2" style="gap:8px">${c.map(x => `<button class="mini" data-go="/bills/category/${esc(x.code)}" style="cursor:pointer;color:inherit;text-align:left"><span class="sq"><span class="tile ${esc(x.color)}" style="width:38px;height:38px;background:none">${icon(x.icon)}</span></span><div class="lb" style="font-size:12px;color:var(--text)">${esc(x.name)}</div></button>`).join('')}</div>
      <div class="group-list" style="margin-top:12px">
        <button class="setting" data-go="/bills/scheduled" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile amber">${icon('i-calendar')}</span><div style="flex:1"><div class="t">Scheduled payments</div><div class="s">Recurring and future-dated bills</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>
        <button class="setting" data-go="/bills/history" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile">${icon('i-receipt')}</span><div style="flex:1"><div class="t">Payment history</div><div class="s">Receipts and confirmations</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>
      </div>`;
  },
  mount(ctx) {
    $('#sf', ctx.el).onsubmit = e => { e.preventDefault(); const q = e.target.q.value.trim(); if (q) go('/bills/search?q=' + encodeURIComponent(q)); };
    const ed = $('#editSaved', ctx.el);
    if (ed) ed.onclick = () => { const on = ed.textContent === 'Edit'; ed.textContent = on ? 'Done' : 'Edit'; $$('[data-del]', ctx.el).forEach(b => { b.hidden = !on; }); };
    ctx.el.addEventListener('click', async e => {
      const d = e.target.closest('[data-del]'); if (!d) return;
      e.stopPropagation(); e.preventDefault();
      if (!await dialog({ title: 'Remove saved biller?', text: 'Your payment history is kept.', confirm: 'Remove' })) return;
      try { await api.del('/api/bills/saved/' + d.dataset.del); toast('Biller removed', 'pos'); ctx.refresh(); } catch (err) { toast(err.message, 'neg'); }
    }, true);
  }
});

async function directory(title, params) {
  const list = await api.get('/api/bills/billers?' + new URLSearchParams(params));
  return `${topbar(title)}${list.length ? `<div class="group-list">${(await Promise.all(list.map(billerRow))).join('')}</div>` : emptyState({ il: 'ml-no-results', title: 'No billers found', text: 'Try another name or browse the categories.', action: '<button class="btn btn-dark btn-sm" data-go="/bills">Browse categories</button>' })}`;
}
route('/bills/category/:code', { title: 'Billers', async render(ctx) { return directory((await catOf(ctx.params.code)).name, { category: ctx.params.code }); } });
route('/bills/search', { title: 'Search', render: ctx => directory(`Results for "${ctx.query.q || ''}"`, { q: ctx.query.q || '' }) });

route('/bills/pay/:id', {
  title: 'Pay bill',
  async render(ctx) {
    const [all, acc] = await Promise.all([api.get('/api/bills/billers'), api.get('/api/accounts')]);
    const b = all.find(x => x.id === ctx.params.id); if (!b) throw new Error('Biller not found.');
    const c = await catOf(b.category);
    // A saved biller always opens with its own reference: an earlier flow is kept only for the same
    // biller and reference (Back from the review), never another reference or amount (audit M16).
    const keep = S.flow.bill?.billerId === b.id && (ctx.query.ref === undefined || ctx.query.ref === S.flow.bill.reference);
    const f = keep ? S.flow.bill : (S.flow.bill = { billerId: b.id, reference: ctx.query.ref || '' });
    f.biller = b;
    const src = acc.filter(a => a.status === 'active' && a.type !== 'goal');
    return `${topbar('Pay bill')}
      <div class="sum-row"><span class="tile ${esc(c.color)}">${icon(c.icon)}</span><div class="txn-main"><div class="txn-name">${esc(b.name)}</div><div class="txn-meta">${esc(c.name)}<i></i>${b.feeMinor ? peso(b.feeMinor) + ' fee' : 'No fee'}</div></div></div>
      <form id="f" class="stack gap-12" style="margin-top:14px" novalidate>
        <label class="field"><span class="field-label">${esc(b.referenceLabel)}</span><input class="input num" name="reference" value="${esc(f.reference)}" autocomplete="off" required autofocus><span class="field-help">${esc(b.referenceHint || '')}</span></label>
        <label class="field"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-dollar')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00" value="${esc(f.amount || '')}" required><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div></label>
        <label class="field"><span class="field-label">Pay from</span><select class="input" name="accountId">${src.map(a => `<option value="${esc(a.id)}"${a.id === f.accountId ? ' selected' : ''}>${esc(a.nickname)} · ${peso(a.availableMinor)} available</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" name="save"${f.save ? ' checked' : ''}>Save this biller</label>
        <label class="field" id="nick" ${f.save ? '' : 'hidden'}><span class="field-label">Nickname (optional)</span><input class="input" name="nickname" maxlength="40" value="${esc(f.nickname || '')}" placeholder="e.g. Home electricity"></label>
        <button class="btn btn-lime btn-lg btn-block">Continue</button></form>`;
  },
  mount(ctx) {
    const f = S.flow.bill, form = $('#f', ctx.el);
    form.save.onchange = () => { $('#nick', ctx.el).hidden = !form.save.checked; };
    form.onsubmit = async e => {
      e.preventDefault(); $$('.field.is-error', ctx.el).forEach(x => x.classList.remove('is-error'));
      const reference = form.reference.value.replace(/\s/g, ''), amount = form.amount.value.replace(/,/g, '');
      if (!reference) return fieldErr(ctx.el, 'reference', `Enter your ${f.biller.referenceLabel.toLowerCase()}.`);
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount) || +amount < 1) return fieldErr(ctx.el, 'amount', 'Enter an amount of at least ₱1.00.');
      const btn = $('button.btn-lime', form); btn.disabled = true;
      try {
        const v = await api.post('/api/bills/validate', { billerId: f.billerId, reference });
        Object.assign(f, { reference: v.reference, amount: (+amount).toFixed(2), amountMinor: Math.round(+amount * 100), feeMinor: v.feeMinor, accountId: form.accountId.value, save: form.save.checked, nickname: form.nickname.value.trim(), key: newKey('bill') });
        go('/bills/review');
      } catch (err) { err.code === 'reference_invalid' ? fieldErr(ctx.el, 'reference', err.message) : toast(err.message, 'neg'); }
      finally { btn.disabled = false; }
    };
  }
});

route('/bills/review', {
  cls: 'no-nav dot-grid',
  async render() {
    const f = S.flow.bill; if (!f?.amountMinor) { go('/bills', { replace: true }); return ''; }
    const acc = (await api.get('/api/accounts')).find(a => a.id === f.accountId);
    const c = await catOf(f.biller.category);
    return `${topbar('Review payment')}
      <div class="stack" style="align-items:center;margin-top:18px">
        <span class="tile ${esc(c.color)}" style="width:84px;height:84px;border-radius:50%">${icon(c.icon, 'ic ic-xl')}</span>
        <div class="faint" style="font-size:12px;margin-top:16px">${esc(f.biller.referenceLabel)} · ${esc(f.reference)}</div>
        <div style="font-size:15px;font-weight:500">${esc(f.biller.name)}</div>
        <div class="num" style="font-size:34px;font-weight:500;letter-spacing:-.02em;margin-top:6px">${peso(f.amountMinor)}</div>
        <button class="chip" style="margin-top:10px;height:30px" data-back>${icon('i-edit', 'ic ic-sm')}Edit details</button>
      </div>
      <div class="pay-sheet">
        <div class="list">
          <div class="sum-row"><span class="tile violet">${icon('i-receipt')}</span><div class="txn-main"><div class="txn-name">Bill amount</div><div class="txn-meta">${meta(Date.now())}</div></div><span class="amt num">${peso(f.amountMinor)}</span></div>
          <div class="sum-row"><span class="tile amber">${icon('i-dollar')}</span><div class="txn-main"><div class="txn-name">Convenience fee</div><div class="txn-meta">${f.feeMinor ? 'Charged by biller' : 'Free'}</div></div><span class="amt ${f.feeMinor ? 'neg' : ''} num">${f.feeMinor ? '-' : ''}${peso(f.feeMinor)}</span></div>
          <div class="sum-row"><span class="tile blue">${icon('i-bank')}</span><div class="txn-main"><div class="txn-name">Total from ${esc(acc?.nickname || 'account')}</div><div class="txn-meta">Convenience fee included</div></div><span class="amt num">${peso(f.amountMinor + f.feeMinor)}</span></div>
        </div>
        <div class="grid grid-2" style="gap:10px;margin-top:14px"><button class="btn btn-dark btn-lg" id="sched">Schedule</button><button class="btn btn-green btn-lg" id="pay">Pay now</button></div>
      </div>`;
  },
  mount(ctx) {
    const f = S.flow.bill; if (!f?.amountMinor) return;
    $('#pay', ctx.el).onclick = async () => {
      try {
        const tx = await authorize({ title: `Pay ${peso(f.amountMinor + f.feeMinor)}`, subtitle: `to ${f.biller.name}`, processing: 'Paying your bill' },
          auth => api.post('/api/bills/pay', { accountId: f.accountId, billerId: f.billerId, reference: f.reference, amount: f.amount, save: f.save, nickname: f.nickname, ...auth }, { idem: f.key }));
        if (!tx) return;
        S.flow.bill = null; S.cache.dash = null;
        showResult(tx, { title: 'Bill paid', doneTo: '/bills' });
      } catch (e) { toast(e.message, 'neg'); }
    };
    // Dates are Manila calendar days (the bank's time zone), so "tomorrow" is never today before
    // 8 AM (audit L18). Cancelling the PIN reopens the sheet with the chosen values (audit L19).
    const openSchedule = (state = { freq: 'once', date: null }) => {
      const tomorrow = ymdManila(Date.now() + 864e5);
      const date = state.date && state.date >= tomorrow ? state.date : tomorrow;
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:4px">Schedule this payment</div><div class="faint" style="font-size:12px;margin-bottom:14px">${peso(f.amountMinor)} to ${esc(f.biller.name)}. We'll remind you a day before.</div>
        <div class="segmented" id="freq">${[['once', 'Once'], ['weekly', 'Weekly'], ['monthly', 'Monthly']].map(([v, l]) => `<button class="${state.freq === v ? 'is-active' : ''}" data-f="${v}">${l}</button>`).join('')}</div>
        <label class="field" style="margin-top:12px"><span class="field-label">First payment date</span><div class="input-wrap">${icon('i-calendar')}<input class="input" type="date" id="start" min="${tomorrow}" value="${esc(date)}"></div></label>
        <div class="faint" style="font-size:11px;margin-top:6px">Paid at 8:00 AM Philippine time.${f.save ? ' The biller is saved too.' : ''}</div>
        <button class="btn btn-green btn-lg btn-block" style="margin-top:14px" id="save">Schedule payment</button>`);
      let freq = state.freq;
      $('#freq', s.el).onclick = e => { const b = e.target.closest('button'); if (!b) return; freq = b.dataset.f; $$('#freq button', s.el).forEach(x => x.classList.toggle('is-active', x === b)); };
      $('#save', s.el).onclick = async () => {
        const d = $('#start', s.el).value; if (!d) return toast('Choose a date.', 'neg');
        if (d < tomorrow) return toast('Choose a date from tomorrow onward.', 'neg');
        const startAt = at8(d);
        try {
          const r = await authorize({ title: 'Schedule payment', subtitle: 'Confirm with your PIN' }, auth => api.post('/api/schedules', { accountId: f.accountId, billerId: f.billerId, reference: f.reference, amount: f.amount, frequency: freq, startAt, ...auth }));
          if (!r) return openSchedule({ freq, date: d });
          if (f.save) { try { await api.post('/api/bills/saved', { billerId: f.billerId, reference: f.reference, nickname: f.nickname }); } catch { /* the schedule matters more; saving can be redone */ } }
          S.flow.bill = null; toast('Payment scheduled', 'pos'); goRoot('/bills/scheduled');
        } catch (e) { toast(e.message, 'neg'); }
      };
    };
    $('#sched', ctx.el).onclick = () => openSchedule();
  }
});

route('/bills/history', {
  title: 'Payment history',
  async render() {
    const h = await api.get('/api/bills/history');
    return `${topbar('Payment history')}${h.length ? `<div class="list">${h.map(p => { const st = STATUS[p.status] || STATUS.pending; return `<div class="txn" role="button" tabindex="0" data-go="/tx/${esc(p.id)}"><span class="tile violet">${icon('i-receipt')}</span><div class="txn-main"><div class="txn-name">${esc(p.biller)}</div><div class="txn-meta">${esc(p.billReference)}<i></i>${meta(p.createdAt).split('<i></i>')[1]}</div></div><div class="txn-end"><div class="amt neg num">-${peso(p.amountMinor + p.feeMinor)}</div><div class="txn-meta"><span class="tag ${st[0]} no-dot" style="height:18px;padding:0 6px;font-size:10px">${st[1]}</span></div></div></div>`; }).join('')}</div>`
      : emptyState({ il: 'ml-no-activity', title: 'No bill payments yet', text: 'Pay your first bill in under a minute.', action: '<button class="btn btn-lime btn-sm" data-go="/bills">Pay a bill</button>' })}`;
  }
});

route('/bills/scheduled', {
  title: 'Scheduled payments',
  async render() {
    const all = await api.get('/api/schedules');
    // Bills only; transfers and goal auto-saves have their own screens (audit L23).
    const s = all.filter(x => x.kind === 'bill');
    const others = { transfer: all.filter(x => x.kind === 'transfer').length, goal: all.filter(x => x.kind === 'goal_deposit').length };
    const F = { once: 'One time', weekly: 'Every week', monthly: 'Every month' };
    const elsewhere = (others.transfer || others.goal) ? `<div class="m-sec"><h4>Other scheduled payments</h4></div><div class="group-list">
      ${others.transfer ? `<button class="setting" data-go="/send/scheduled" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile blue">${icon('i-send')}</span><div style="flex:1"><div class="t">Scheduled transfers</div><div class="s">${others.transfer} active or paused</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>` : ''}
      ${others.goal ? `<button class="setting" data-go="/savings" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile lime">${icon('i-target')}</span><div style="flex:1"><div class="t">Goal auto-save</div><div class="s">${others.goal} goal${others.goal > 1 ? 's' : ''} saving automatically</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>` : ''}</div>` : '';
    return `${topbar('Scheduled payments')}${s.length ? `<div class="list">${s.map(x => `<div class="m-card" style="padding:14px">
        <div class="row gap-10"><span class="tile ${x.kind === 'bill' ? 'violet' : x.kind === 'transfer' ? 'blue' : 'lime'}">${icon(x.kind === 'bill' ? 'i-receipt' : x.kind === 'transfer' ? 'i-send' : 'i-target')}</span><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${esc(x.title)}</div><div class="faint" style="font-size:11px">${F[x.frequency]}${x.reference ? ' · ' + esc(x.reference) : ''}</div></div><span class="tag ${x.status === 'active' ? 'tag-pos' : 'tag-neu'}">${x.status === 'active' ? 'Active' : 'Paused'}</span></div>
        <div class="row" style="margin-top:12px"><div><div class="card-label">${x.status === 'active' ? 'Next payment' : 'Next date when resumed'}</div><div class="num" style="font-size:15px;font-weight:500">${peso(x.amountMinor)} · ${new Date(x.nextRunAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' })}</div></div></div>
        ${x.lastError ? `<div class="alert neg" style="margin-top:10px;padding:10px">${icon('i-alert')}<div>Last attempt failed: ${esc(x.lastError)}</div></div>` : ''}
        ${schedActions(x)}</div>`).join('')}</div>`
      : emptyState({ il: 'ml-no-alerts', title: 'No scheduled bills', text: 'Schedule a bill from the review screen and we will pay it on time.', action: '<button class="btn btn-lime btn-sm" data-go="/bills">Pay a bill</button>' })}${elsewhere}`;
  },
  mount(ctx) {
    wireSchedActions(ctx, { pause: 'Schedule paused', resume: 'Schedule resumed', cancel: 'Schedule cancelled' },
      { title: 'Cancel this schedule?', text: 'Future payments will stop. Past payments are not affected.', confirm: 'Cancel schedule', cancel: 'Keep' });
  }
});
void initials;
