// Mobile load & data: number entry (own / recent numbers), network auto-detect with manual
// override, regular load and promos by type, pay from an account with PIN, purchase history.
import { route, api, S, topbar, toast, authorize } from '../app.js';
import { $, $$, icon, esc, peso, emptyState, meta } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

const local = m => { const d = String(m || '').replace(/[\s-]/g, ''); return /^\+639\d{9}$/.test(d) ? '0' + d.slice(3) : d; };
const pretty = m => { const d = local(m); return /^09\d{9}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : d; };
const KINDS = [['regular', 'Regular'], ['data', 'Data'], ['combo', 'Data + calls'], ['calls', 'Texts']];

route('/load', {
  title: 'Buy load',
  async render() {
    const [r, accounts] = await Promise.all([api.get('/api/load/recent'), api.get('/api/accounts')]);
    const usable = accounts.filter(a => a.type !== 'goal' && a.status === 'active');
    const f = (S.flow.load = { mobile: local(r.own), network: null, kind: 'regular', product: null, accountId: usable[0]?.id });
    const chips = [{ mobile: local(r.own), label: 'My number' }, ...r.recent.filter(x => x.mobile !== local(r.own)).map(x => ({ mobile: x.mobile, label: pretty(x.mobile), net: x.network }))];
    return `${topbar('Buy load')}
      <label class="field" data-f="mobile"><span class="field-label">Mobile number</span><div class="input-wrap">${icon('i-phone')}<input class="input num" name="mobile" inputmode="tel" maxlength="13" placeholder="09XX XXX XXXX" value="${esc(f.mobile)}" autocomplete="tel"></div><span class="field-help" hidden></span></label>
      <div class="hscroll" style="margin-top:8px">${chips.map(c => `<button class="chip" data-num="${esc(c.mobile)}"${c.net ? ` data-net="${esc(c.net)}"` : ''}>${esc(c.label)}</button>`).join('')}</div>
      <div class="m-sec"><h4>Network</h4><span class="faint" style="font-size:11px" id="netHint"></span></div>
      <div class="hscroll" id="nets"></div>
      <div class="faint" id="catHint" style="font-size:11px;margin-top:6px" hidden></div>
      <div class="segmented subtle" id="kinds" style="margin-top:14px">${KINDS.map(([k, l]) => `<button data-k="${k}" class="${k === 'regular' ? 'is-active' : ''}">${l}</button>`).join('')}</div>
      <div class="list" id="products" style="margin-top:10px"></div>
      <div class="m-sec"><h4>Pay from</h4></div>
      <select class="input" id="acct" aria-label="Pay from">${usable.map(a => `<option value="${esc(a.id)}">${esc(a.nickname)} · ${peso(a.availableMinor)}</option>`).join('')}</select>
      <button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" id="buy" disabled>Choose a load</button>
      <div class="m-sec"><h4>Recent purchases</h4></div>
      ${r.history.length ? `<div class="list">${r.history.slice(0, 8).map(h => `<div class="txn" role="button" tabindex="0" data-go="/tx/${esc(h.transactionId)}"><span class="tile violet">${icon('i-phone')}</span><div class="txn-main"><div class="txn-name">${esc(h.product)} · ${esc(h.networkName || '')}</div><div class="txn-meta num">${esc(pretty(h.mobile))}<i></i>${meta(h.createdAt).split('<i></i>')[1]}</div></div><div class="txn-end"><div class="amt ${h.status === 'completed' ? 'neg' : ''} num"${h.status === 'completed' ? '' : ' style="text-decoration:line-through;color:var(--text-3)"'}>-${peso(h.amountMinor)}</div><div class="txn-meta">${h.status === 'completed' ? 'Sent' : 'Returned'}</div></div></div>`).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No load purchases yet', text: 'Top up any Philippine mobile number in seconds.' })}`;
  },
  async mount(ctx) {
    const f = S.flow.load, el = ctx.el;
    const input = $('[name=mobile]', el), field = $('[data-f=mobile]', el), help = $('.field-help', field);
    const setErr = msg => { field.classList.toggle('is-error', !!msg); help.hidden = !msg; help.textContent = msg || ''; };
    let cat = null, seq = 0;
    const paintProducts = () => {
      const list = (cat?.products || []).filter(p => p.kind === f.kind);
      $('#products', el).innerHTML = !f.network ? `<div class="faint" style="font-size:12px;text-align:center;padding:12px">Enter a number or pick the network to see loads.</div>`
        : list.map(p => `<label class="setting" style="cursor:pointer"><span class="tile ${p.kind === 'regular' ? 'lime' : p.kind === 'data' ? 'blue' : p.kind === 'combo' ? 'violet' : 'cyan'}">${icon(p.kind === 'regular' ? 'i-phone' : p.kind === 'data' ? 'i-globe' : 'i-mail')}</span><div style="flex:1"><div class="t">${esc(p.name)}</div><div class="s">${esc(p.description)}</div></div><span class="num" style="font-size:13px;font-weight:500">${peso(p.priceMinor, 0)}</span><span class="radio"><input type="radio" name="prod" value="${esc(p.code)}"${f.product?.code === p.code ? ' checked' : ''} aria-label="${esc(p.name)} ${peso(p.priceMinor, 0)}"></span></label>`).join('');
      paintBuy();
    };
    const paintBuy = () => { const b = $('#buy', el); b.disabled = !f.product; b.textContent = f.product ? `Buy ${f.product.name} · ${peso(f.product.priceMinor, 0)}` : 'Choose a load'; };
    const paintNets = () => {
      $('#nets', el).innerHTML = (cat?.networks || []).map(n => `<button class="chip${n.code === f.network ? ' is-selected' : ''}" data-n="${esc(n.code)}">${esc(n.name)}</button>`).join('');
      $('#netHint', el).textContent = cat?.detected && cat.detected === f.network ? 'Detected from the number' : '';
      // The catalog explains which networks are not detected automatically (TM, TNT, ported numbers) (audit L35).
      const h = $('#catHint', el); h.textContent = cat?.hint || ''; h.hidden = !cat?.hint;
    };
    const load = async (network) => {
      const n = ++seq;
      const m = input.value.replace(/[\s-]/g, '');
      const valid = /^(09\d{9}|\+639\d{9})$/.test(m);
      try {
        cat = await api.get('/api/load/catalog?' + new URLSearchParams({ ...(valid ? { mobile: m } : {}), ...(network ? { network } : {}) }));
        if (n !== seq) return;
        if (network !== undefined || !f.network || (cat.detected && !network)) f.network = cat.network;
        if (f.product && !cat.products.some(p => p.code === f.product.code)) f.product = null;
        f.mobile = valid ? local(m) : '';
        paintNets(); paintProducts();
      } catch (e) { if (n === seq) toast(e.message, 'neg'); }
    };
    input.addEventListener('input', () => { setErr(''); const m = input.value.replace(/[\s-]/g, ''); if (/^(09\d{9}|\+639\d{9})$/.test(m)) { f.network = null; f.product = null; load(); } });
    el.addEventListener('click', e => {
      const num = e.target.closest('[data-num]'); if (num) { input.value = num.dataset.num; setErr(''); f.network = null; f.product = null; load(num.dataset.net); return; }
      const nb = e.target.closest('[data-n]'); if (nb) { f.network = nb.dataset.n; f.product = null; load(nb.dataset.n); return; }
      const kb = e.target.closest('[data-k]'); if (kb) { f.kind = kb.dataset.k; $$('#kinds button', el).forEach(x => x.classList.toggle('is-active', x === kb)); paintProducts(); }
    });
    el.addEventListener('change', e => { if (e.target.name === 'prod') { f.product = cat.products.find(p => p.code === e.target.value); paintBuy(); } if (e.target.id === 'acct') f.accountId = e.target.value; });
    $('#buy', el).onclick = async () => {
      const m = input.value.replace(/[\s-]/g, '');
      if (!/^(09\d{9}|\+639\d{9})$/.test(m)) return setErr('Enter a valid mobile number (09XX XXX XXXX).');
      if (!f.network) return toast('Choose the network.', 'neg');
      if (!f.product) return;
      const key = newKey('ld');
      const net = cat.networks.find(n => n.code === f.network)?.name;
      try {
        const tx = await authorize({ title: `Buy ${f.product.name}`, subtitle: `${peso(f.product.priceMinor)} for ${pretty(m)} · ${net}`, processing: 'Sending your load' },
          auth => api.post('/api/load', { accountId: $('#acct', el).value, mobile: m, network: f.network, productCode: f.product.code, ...auth }, { idem: key }));
        if (!tx) return;
        S.cache.dash = null;
        showResult(tx, { title: 'Load sent', doneTo: '/home' });
      } catch (e) { toast(e.message, 'neg'); }
    };
    load();
  }
});
