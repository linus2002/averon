// Cash in (linked bank pull, over the counter, bank transfer instructions) and cash out
// (bank / e-wallet via InstaPay, cash pickup code) with fee breakdown and confirmation.
import { route, api, S, go, topbar, toast, authorize, dialog, sheet } from '../app.js';
import { $, $$, icon, esc, peso, amtText, copy, meta } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

const options = async (force) => (!force && S.cache.cashOpts) || (S.cache.cashOpts = await api.get('/api/cash/options'));
const fieldErr = (el, name, msg) => { const f = $(`[name="${name}"]`, el)?.closest('.field'); if (!f) return toast(msg, 'neg'); f.classList.add('is-error'); let h = $('.field-help', f); if (!h) { h = document.createElement('span'); h.className = 'field-help'; f.appendChild(h); } h.dataset.o ??= h.textContent; h.textContent = msg; };
const clearErrs = el => $$('.field.is-error', el).forEach(f => { f.classList.remove('is-error'); const h = $('.field-help', f); if (h?.dataset.o !== undefined) h.textContent = h.dataset.o; });
const row = (go, tile, ic, t, s) => `<button class="setting" data-go="${go}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${tile}">${icon(ic)}</span><div style="flex:1"><div class="t">${esc(t)}</div><div class="s">${esc(s)}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`;
const amountField = (help, max) => `<label class="field"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-dollar')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00" autofocus${max ? ` data-max="${max}"` : ''}><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help">${esc(help)}</span></label>
  <div class="quick-amts" style="justify-content:flex-start">${[500, 1000, 2000, 5000].map(v => `<button type="button" class="chip" data-amt="${v}">₱${v.toLocaleString('en-PH')}</button>`).join('')}</div>`;
const wireQuick = el => $$('[data-amt]', el).forEach(b => b.onclick = () => { $('[name=amount]', el).value = b.dataset.amt; clearErrs(el); });
/** Remembered amount for the cash-out forms (filled in after render, see prefill). */
const fill = p => (p ? `<template data-amount="${esc((p.minor / 100).toFixed(2))}"></template>` : '');
const prefill = el => { const t = $('template[data-amount]', el); if (t) $('[name=amount]', el).value = t.dataset.amount; };
const parseAmt = v => { const s = String(v || '').replace(/,/g, ''); return /^\d{1,9}(\.\d{1,2})?$/.test(s) ? Math.round(+s * 100) : 0; };

// ----- cash in -------------------------------------------------------------------------------
route('/cash-in', {
  title: 'Cash in',
  async render() {
    const o = await options(true);
    const go = { linked_bank: '/cash-in/linked', otc: '/cash-in/amount?m=otc', transfer_in: '/cash-in/transfer' };
    const tile = { linked_bank: 'blue', otc: 'green soft-green', transfer_in: 'lime' };
    return `${topbar('Cash in')}
      <div class="m-card"><div class="card-label">Adding money to</div><div style="font-size:14px;font-weight:500;margin-top:2px">${esc(o.primary.nickname)} · •••• ${esc(o.primary.number.slice(-4))}</div><div class="faint num" style="font-size:12px">${peso(o.primary.availableMinor)} available</div></div>
      <div class="m-sec"><h4>Choose a method</h4></div>
      <div class="group-list">${o.cashIn.map(m => row(go[m.code], tile[m.code], m.icon, m.name, `${m.detail}${m.feeMinor ? ` · ${peso(m.feeMinor)} fee` : ''}`)).join('')}</div>`;
  }
});

route('/cash-in/linked', {
  title: 'Linked bank accounts',
  async render() {
    const o = await options(true);
    const keep = o.linked.some(l => l.id === S.flow.cashIn?.linkedId);
    S.flow.cashIn = { ...(S.flow.cashIn || {}), linkedId: keep ? S.flow.cashIn.linkedId : o.linked[0]?.id };
    return `${topbar('Linked bank accounts')}
      ${o.linked.length ? `<div class="list">${o.linked.map(l => `<div class="row gap-6"><label class="setting" style="cursor:pointer;flex:1;min-width:0"><span class="tile blue">${icon('i-bank')}</span><div style="flex:1;min-width:0"><div class="t">${esc(l.bankName)}</div><div class="s">${esc(l.accountName)} · ${esc(l.numberMasked)}</div></div><span class="radio"><input type="radio" name="linked" value="${esc(l.id)}"${l.id === S.flow.cashIn.linkedId ? ' checked' : ''}></span></label><button type="button" class="ib ib-sm ib-plain" data-rm="${esc(l.id)}" aria-label="Unlink ${esc(l.bankName)}">${icon('i-x')}</button></div>`).join('')}</div>`
        : `<div class="empty"><div class="empty-title">No linked accounts</div><p class="empty-text">Link an account at another bank to pull money in over InstaPay.</p></div>`}
      <button class="btn btn-dark btn-block" style="margin-top:12px" id="add">${icon('i-plus', 'ic ic-sm')}Link a bank account</button>
      ${o.linked.length ? '<button class="btn btn-lime btn-lg btn-block" style="margin-top:10px" id="next">Continue</button>' : ''}`;
  },
  mount(ctx) {
    const n = $('#next', ctx.el);
    if (n) n.onclick = () => { S.flow.cashIn.linkedId = $('input[name=linked]:checked', ctx.el)?.value; if (!S.flow.cashIn.linkedId) return toast('Choose an account.', 'neg'); go('/cash-in/amount?m=linked_bank'); };
    ctx.el.addEventListener('change', e => { if (e.target.name === 'linked') S.flow.cashIn.linkedId = e.target.value; });
    ctx.el.addEventListener('click', async e => {
      const b = e.target.closest('[data-rm]'); if (!b) return; e.preventDefault(); e.stopPropagation();
      if (!await dialog({ title: 'Unlink this account?', text: 'You can link it again anytime.', confirm: 'Unlink' })) return;
      try { await api.del('/api/cash/linked/' + b.dataset.rm); S.flow.cashIn.linkedId = null; toast('Account unlinked', 'pos'); ctx.refresh(); } catch (err) { toast(err.message, 'neg'); }
    });
    $('#add', ctx.el).onclick = async () => {
      const o = await options();
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Link a bank account</div>
        <form id="lf" class="stack gap-12" novalidate>
          <label class="field"><span class="field-label">Bank</span><select class="input" name="bankCode"><option value="">Choose a bank</option>${o.banks.map(b => `<option value="${esc(b.code)}">${esc(b.name)}</option>`).join('')}</select></label>
          <label class="field"><span class="field-label">Account number</span><input class="input num" name="accountNumber" inputmode="numeric" maxlength="16" placeholder="10 to 16 digits"><span class="field-help">Must be an account in your own name.</span></label>
          <button class="btn btn-lime btn-block">Link account</button></form>`);
      $('#lf', s.el).onsubmit = async e => {
        e.preventDefault(); clearErrs(s.el);
        const bankCode = e.target.bankCode.value, accountNumber = e.target.accountNumber.value.replace(/\D/g, '');
        if (!bankCode) return fieldErr(s.el, 'bankCode', 'Choose a bank.');
        if (!/^\d{10,16}$/.test(accountNumber)) return fieldErr(s.el, 'accountNumber', 'Enter 10 to 16 digits.');
        try {
          const before = new Set(o.linked.map(l => l.id));
          const r = await authorize({ title: 'Link bank account', subtitle: 'Confirm with your PIN' }, auth => api.post('/api/cash/linked', { bankCode, accountNumber, ...auth }));
          if (!r) return;
          // The account just linked is the one selected, whatever order the list comes in (audit L25).
          toast('Bank account linked', 'pos'); S.flow.cashIn.linkedId = (r.find(l => !before.has(l.id)) || r[r.length - 1])?.id; S.cache.cashOpts = null; ctx.refresh();
        } catch (err) { toast(err.message, 'neg'); }
      };
    };
  }
});

route('/cash-in/amount', {
  title: 'Cash in',
  async render(ctx) {
    const o = await options(); const m = o.cashIn.find(x => x.code === ctx.query.m);
    if (!m) { go('/cash-in', { replace: true }); return ''; }
    const l = m.code === 'linked_bank' && o.linked.find(x => x.id === S.flow.cashIn?.linkedId);
    if (m.code === 'linked_bank' && !l) { go('/cash-in/linked', { replace: true }); return ''; }
    return `${topbar('Cash in')}
      <div class="sum-row"><span class="tile ${m.code === 'otc' ? 'green soft-green' : 'blue'}">${icon(m.icon)}</span><div class="txn-main"><div class="txn-name">${esc(l ? l.bankName : m.name)}</div><div class="txn-meta">${esc(l ? l.numberMasked : m.detail)}</div></div></div>
      <form id="f" class="stack gap-12" style="margin-top:14px" novalidate>${amountField(`₱100 to ₱100,000${m.feeMinor ? ` · ${peso(m.feeMinor)} fee deducted` : ' · free'}`)}
        <button class="btn btn-green btn-lg btn-block" id="go">${m.code === 'otc' ? 'Get payment code' : 'Add money'}</button></form>`;
  },
  async mount(ctx) {
    const o = await options(); const m = o.cashIn.find(x => x.code === ctx.query.m); if (!m) return;
    wireQuick(ctx.el);
    const key = newKey('ci');
    $('#f', ctx.el).onsubmit = async e => {
      e.preventDefault(); clearErrs(ctx.el);
      const minor = parseAmt(e.target.amount.value);
      if (minor < 10_000) return fieldErr(ctx.el, 'amount', 'The minimum cash in is ₱100.');
      if (minor > 10_000_000) return fieldErr(ctx.el, 'amount', 'The maximum per cash in is ₱100,000.');
      const btn = $('#go', ctx.el); btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Processing';
      try {
        const body = { method: m.code, accountId: o.primary.id, linkedId: S.flow.cashIn?.linkedId, amount: (minor / 100).toFixed(2) };
        // Pulling from a linked bank needs the PIN; an over-the-counter code does not move money yet.
        const tx = m.code === 'linked_bank'
          ? await authorize({ title: `Add ${peso(minor)}`, subtitle: 'From your linked bank · enter your PIN', processing: 'Adding money' }, auth => api.post('/api/cash/in', { ...body, ...auth }, { idem: key }))
          : await api.post('/api/cash/in', body, { idem: key });
        if (!tx) return;
        S.cache.dash = null;
        if (m.code === 'otc') {
          const md = tx.metadata || {};
          const hrs = Math.max(1, Math.round(((md.expiresAt || Date.now()) - Date.now()) / 3600e3));
          showResult(tx, { doneTo: '/home', headline: 'Your cash-in code', tag: ['tag-info', 'Code ready'], text: `Pay this code at any partner outlet within ${hrs} hours. Your balance goes up once the outlet confirms the payment.`, extraHtml: `<div class="m-card" style="margin-top:16px;text-align:center"><div class="card-label">Payment code</div><div class="num" style="font-size:28px;font-weight:500;letter-spacing:.06em;margin-top:4px">${esc(String(md.payCode).replace(/(\d{3})(?=\d)/g, '$1 '))}</div><button class="btn btn-dark btn-xs" style="margin-top:8px" data-copy-text="${esc(md.payCode)}">${icon('i-copy', 'ic ic-sm')}Copy code</button><div class="faint" style="font-size:11px;margin-top:8px">Valid until ${new Date(md.expiresAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div></div>
            <div class="m-card" style="margin-top:8px">${['Go to any partner store or remittance center.', `Say you're paying for ${S.config.brandName} cash in and show this code.`, `Pay ${peso(tx.amountMinor)} in cash. ${peso(tx.feeMinor)} fee is deducted.`, 'Keep the receipt. Your balance updates in minutes.'].map((s, i) => `<div class="row gap-10" style="padding:6px 0;font-size:12.5px"><span class="count dark">${i + 1}</span><span>${esc(s)}</span></div>`).join('')}</div>` });
        } else showResult(tx, { title: 'Money added', doneTo: '/home' });
      } catch (err) { toast(err.message, 'neg'); }
      finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = m.code === 'otc' ? 'Get payment code' : 'Add money'; } }
    };
  }
});

route('/cash-in/transfer', {
  title: 'Bank transfer',
  async render() {
    const o = await options();
    const name = `${S.me.firstName || ''} ${S.me.lastName || ''}`.trim();
    const kv = (l, v, c) => `<div class="sum-row"><div class="txn-main"><div class="txn-meta">${l}</div><div class="txn-name num" style="font-size:14px">${esc(v)}</div></div>${c ? `<button class="ib ib-sm ib-plain" data-copy="${esc(v)}" aria-label="Copy ${l.toLowerCase()}">${icon('i-copy')}</button>` : ''}</div>`;
    return `${topbar('Bank transfer')}
      <div style="font-size:15px;font-weight:500">Send money from another bank</div><div class="faint" style="font-size:12px;margin-top:4px">Use these details in your other bank's or e-wallet's app.</div>
      <div class="list" style="margin-top:14px">${kv('Bank', S.config.brandName, false)}${kv('Account name', name, true)}${kv('Account number', o.primary.number, true)}</div>
      <div class="alert info" style="margin-top:12px">${icon('i-info')}<div><div class="alert-title">InstaPay or PESONet</div>InstaPay arrives in seconds, up to ₱50,000. PESONet has no upper limit and is credited the same banking day if sent before the cut-off. The sending bank may charge a fee.</div></div>
      ${S.config.sandbox ? `<button class="btn btn-dark btn-block" style="margin-top:12px" id="sim">Sandbox: simulate an incoming ₱1,000 InstaPay</button>` : ''}`;
  },
  mount(ctx) {
    $$('[data-copy]', ctx.el).forEach(b => b.onclick = () => copy(b.dataset.copy, 'Copied'));
    const s = $('#sim', ctx.el);
    if (s) s.onclick = async () => { try { const tx = await api.post('/api/sandbox/incoming', { amount: '1000.00', from: 'Sandbox sender' }); S.cache.dash = null; showResult(tx, { doneTo: '/home' }); } catch (e) { toast(e.message, 'neg'); } };
  }
});

// ----- cash out ------------------------------------------------------------------------------
route('/cash-out', {
  title: 'Cash out',
  async render() {
    const o = await options(true);
    return `${topbar('Cash out')}
      <div class="m-card"><div class="card-label">Available in ${esc(o.primary.nickname)}</div><div class="bal num" style="font-size:24px;margin-top:4px">${peso(o.primary.availableMinor)}</div></div>
      <div class="m-sec"><h4>Choose a method</h4></div>
      <div class="group-list">${o.cashOut.map(m => row(m.code === 'bank' ? '/cash-out/bank' : '/cash-out/otc', m.code === 'bank' ? 'blue' : 'red soft-red', m.icon, m.name, `${m.detail} · ${peso(m.feeMinor)} fee`)).join('')}</div>`;
  }
});

route('/cash-out/bank', {
  title: 'Cash out to bank',
  async render() {
    const o = await options();
    const fee = o.cashOut.find(m => m.code === 'bank').feeMinor;
    // Back from the review ("Edit amount") shows what was entered (audit M18).
    const p = S.flow.cashOut?.method === 'bank' ? S.flow.cashOut : null;
    return `${topbar('Cash out to bank')}
      <form id="f" class="stack gap-12" novalidate>
        <label class="field"><span class="field-label">Bank or e-wallet</span><select class="input" name="bankCode"><option value="">Choose one</option>${o.banks.map(b => `<option value="${esc(b.code)}"${p?.bankCode === b.code ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">Account number</span><input class="input num" name="accountNumber" inputmode="numeric" maxlength="16" placeholder="10 to 16 digits" value="${esc(p?.accountNumber || '')}"></label>
        <div id="who"${p ? '' : ' hidden'}>${p ? `<div class="faint" style="font-size:12px">Account name: ${esc(p.accountName)}</div>` : ''}</div>${fill(p)}
        ${amountField(`${peso(fee)} InstaPay fee · up to ₱50,000 · available ${peso(o.primary.availableMinor)}`)}
        <button class="btn btn-lime btn-lg btn-block" id="go">Review</button></form>`;
  },
  async mount(ctx) {
    const o = await options(); const fee = o.cashOut.find(m => m.code === 'bank').feeMinor;
    wireQuick(ctx.el); prefill(ctx.el);
    $$('[name=bankCode],[name=accountNumber]', ctx.el).forEach(i => i.addEventListener('input', () => { $('#who', ctx.el).hidden = true; }));
    $('#f', ctx.el).onsubmit = async e => {
      e.preventDefault(); clearErrs(ctx.el);
      const f = e.target, bankCode = f.bankCode.value, accountNumber = f.accountNumber.value.replace(/\D/g, ''), minor = parseAmt(f.amount.value);
      if (!bankCode) return fieldErr(ctx.el, 'bankCode', 'Choose a bank or e-wallet.');
      if (!/^\d{10,16}$/.test(accountNumber)) return fieldErr(ctx.el, 'accountNumber', 'Enter 10 to 16 digits.');
      if (minor < 10_000) return fieldErr(ctx.el, 'amount', 'The minimum cash out is ₱100.');
      if (minor > 5_000_000) return fieldErr(ctx.el, 'amount', 'InstaPay allows up to ₱50,000 per transfer.');
      if (minor + fee > o.primary.availableMinor) return fieldErr(ctx.el, 'amount', `Not enough balance including the ${peso(fee)} fee.`);
      try {
        const v = await api.post('/api/transfers/verify-recipient', { rail: 'instapay', bankCode, accountNumber });
        S.flow.cashOut = { method: 'bank', bankCode, accountNumber, accountName: v.name, bankName: v.bankName, masked: v.accountMasked, minor, fee, key: newKey('co') };
        go('/cash-out/review');
      } catch (err) { fieldErr(ctx.el, 'accountNumber', err.message); }
    };
  }
});

route('/cash-out/otc', {
  title: 'Cash pickup',
  async render() {
    const o = await options();
    const fee = o.cashOut.find(m => m.code === 'otc').feeMinor;
    return `${topbar('Cash pickup')}
      <div class="alert info">${icon('i-info')}<div><div class="alert-title">How it works</div>We give you a claim code. Show it with a valid ID at a partner outlet within 72 hours to collect the cash.</div></div>
      <form id="f" class="stack gap-12" style="margin-top:12px" novalidate>${fill(S.flow.cashOut?.method === 'otc' ? S.flow.cashOut : null)}${amountField(`Multiples of ₱100 · ${peso(fee)} fee · available ${peso(o.primary.availableMinor)}`)}
        <button class="btn btn-lime btn-lg btn-block">Review</button></form>`;
  },
  async mount(ctx) {
    const o = await options(); const fee = o.cashOut.find(m => m.code === 'otc').feeMinor;
    wireQuick(ctx.el); prefill(ctx.el);
    $('#f', ctx.el).onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      const minor = parseAmt(e.target.amount.value);
      if (minor < 10_000) return fieldErr(ctx.el, 'amount', 'The minimum cash out is ₱100.');
      if (minor % 10_000) return fieldErr(ctx.el, 'amount', 'Use multiples of ₱100 (e.g. ₱1,500).');
      if (minor + fee > o.primary.availableMinor) return fieldErr(ctx.el, 'amount', `Not enough balance including the ${peso(fee)} fee.`);
      S.flow.cashOut = { method: 'otc', minor, fee, key: newKey('co') };
      go('/cash-out/review');
    };
  }
});

route('/cash-out/review', {
  cls: 'no-nav dot-grid',
  async render() {
    const f = S.flow.cashOut; if (!f) { go('/cash-out', { replace: true }); return ''; }
    const o = await options();
    return `${topbar('Review cash out')}
      <div class="stack" style="align-items:center;margin-top:18px">
        <span class="tile ${f.method === 'bank' ? 'blue' : 'red soft-red'}" style="width:84px;height:84px;border-radius:50%">${icon(f.method === 'bank' ? 'i-bank' : 'i-cash-out', 'ic ic-xl')}</span>
        <div class="faint" style="font-size:12px;margin-top:16px">${f.method === 'bank' ? `${esc(f.bankName)} · ${esc(f.masked)}` : 'Partner outlets nationwide'}</div>
        <div style="font-size:15px;font-weight:500">${f.method === 'bank' ? esc(f.accountName) : 'Cash pickup'}</div>
        <div class="num" style="font-size:34px;font-weight:500;letter-spacing:-.02em;margin-top:6px">${peso(f.minor)}</div>
        <button class="chip" style="margin-top:10px;height:30px" data-back>${icon('i-edit', 'ic ic-sm')}Edit amount</button>
      </div>
      <div class="pay-sheet">
        <div class="list">
          <div class="sum-row"><span class="tile green">${icon('i-cash-out')}</span><div class="txn-main"><div class="txn-name">Cash out amount</div><div class="txn-meta">${meta(Date.now())}</div></div><span class="amt pos num">${peso(f.minor)}</span></div>
          <div class="sum-row"><span class="tile amber">${icon('i-dollar')}</span><div class="txn-main"><div class="txn-name">Transaction fee</div><div class="txn-meta">${f.method === 'bank' ? 'InstaPay' : 'Cash pickup'}</div></div><span class="amt neg num">-${peso(f.fee)}</span></div>
          <div class="sum-row"><span class="tile violet">${icon('i-receive')}</span><div class="txn-main"><div class="txn-name">Total deducted</div><div class="txn-meta">From ${esc(o.primary.nickname)}</div></div><span class="amt num">${peso(f.minor + f.fee)}</span></div>
        </div>
        <button class="btn btn-green btn-block btn-lg" style="margin-top:14px" id="go">Confirm cash out</button>
      </div>`;
  },
  async mount(ctx) {
    const f = S.flow.cashOut; if (!f) return;
    const o = await options();
    $('#go', ctx.el).onclick = async e => {
      const btn = e.currentTarget; if (btn.disabled) return;
      btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Processing';
      const idle = () => { if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Confirm cash out'; } };
      try {
        const tx = await authorize({ title: `Cash out ${peso(f.minor)}`, subtitle: 'Confirm with your PIN', processing: 'Processing cash out' },
          auth => api.post('/api/cash/out', { method: f.method, accountId: o.primary.id, bankCode: f.bankCode, accountNumber: f.accountNumber, accountName: f.accountName, amount: (f.minor / 100).toFixed(2), ...auth }, { idem: f.key }));
        if (!tx) return idle();
        S.flow.cashOut = null; S.cache.dash = null; S.cache.cashOpts = null;
        const md = tx.metadata || {};
        showResult(tx, { title: f.method === 'otc' ? 'Claim code ready' : 'Cash out sent', doneTo: '/home', extraHtml: md.claimCode && tx.status === 'completed' ? `<div class="m-card" style="margin-top:16px;text-align:center"><div class="card-label">Claim code</div><div class="num" style="font-size:28px;font-weight:500;letter-spacing:.06em;margin-top:4px">${esc(md.claimCode)}</div><div class="faint" style="font-size:11px;margin-top:6px">Show this code and a valid ID at any partner outlet before ${new Date(md.expiresAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Never share it with anyone else.</div></div>` : '' });
      } catch (e) { toast(e.message, 'neg'); idle(); }
    };
  }
});
