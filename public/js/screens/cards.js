// Cards: card list (kit wallet screen: lime hero bank-card, dark cards), card management
// (freeze, secure reveal, controls, daily limit, card PIN, activation, replacement, history)
// and the sandbox card-payment simulator.
import { route, api, S, go, topbar, sheet, dialog, authorize, toast } from '../app.js';
import { $, $$, icon, esc, peso, txRow, keypad, emptyState } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

// ----- helpers ----------------------------------------------------------------------------
const hiddenBal = () => { try { return localStorage.getItem('lux.hideBal') === '1'; } catch { return false; } };
const maskPan = l4 => `**** **** **** ${l4}`;
const STATUS = {
  active: ['tag-pos', 'Active'], frozen: ['tag-info', 'Frozen'], ordered: ['tag-warn', 'On its way'],
  inactive: ['tag-warn', 'Not activated'], blocked: ['tag-neg', 'Blocked'], replaced: ['tag-neu', 'Replaced']
};
const statusTag = c => { const s = STATUS[c.status] || ['tag-neu', c.status]; return `<span class="tag ${s[0]}">${esc(s[1])}</span>`; };
const kindTag = c => `<span class="tag tag-neu no-dot">${c.kind === 'virtual' ? 'Virtual' : 'Physical'}</span>`;
const kindWord = c => (c.kind === 'virtual' ? 'virtual' : 'physical');
const balanceFor = (c, accounts) => accounts.find(a => a.id === c.accountId)?.availableMinor ?? 0;
const canActivate = c => c.kind === 'physical' && ['ordered', 'inactive'].includes(c.status);
const weakPin = p => /^(\d)\1{5}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);
/** "1,500.50" / "1500" -> 150050 (centavos), or null when not a valid amount. */
const parseMoney = s => {
  const v = String(s ?? '').replace(/[,\s₱]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  const [w, f = ''] = v.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};
const decStr = minor => (minor / 100).toFixed(2);

/** Kit .bank-card markup (lime when hero, .dark otherwise). */
function cardHtml(c, bal, { hero = false, eye = false, link = false } = {}) {
  const linkAttrs = link ? ` role="button" tabindex="0" data-go="/cards/${esc(c.id)}" aria-label="Manage ${kindWord(c)} card ending ${esc(c.last4)}" style="cursor:pointer"` : '';
  return `<div class="bank-card${hero ? '' : ' dark'}" data-card="${esc(c.id)}"${linkAttrs}>
    <div class="main">
      <div class="net">Averon <span${hero ? '' : ' class="faint"'} style="font-size:11px;font-style:normal;font-weight:400${hero ? ';opacity:.7' : ''}">${kindWord(c)}</span></div>
      <div class="pan num"><span data-pan>${maskPan(esc(c.last4))}</span>${eye ? `<button type="button" data-eye aria-label="Show card details">${icon('i-eye-off', 'ic ic-sm')}</button>` : ''}</div>
      <div class="lb" data-lb>Balance</div>
      <div class="bal num${hiddenBal() ? ' is-masked' : ''}">${peso(bal)}</div>
    </div>
    <div class="side">${icon('i-contactless', 'ic ic-lg')}<span class="chip">${icon('i-chip', 'ic ic-sm')}</span></div>
  </div>`;
}

/** Secure reveal: PIN step-up, show PAN / expiry / CVV in place, re-mask automatically. Nothing is stored. */
async function revealCard(cardEl, card) {
  if (!cardEl) return;
  if (cardEl._hideDetails) { cardEl._hideDetails(); return; }
  let d;
  try {
    d = await authorize({ title: 'Show card details', subtitle: 'Enter your banking PIN to see the full card number', processing: 'Getting card details' },
      auth => api.post(`/api/cards/${card.id}/reveal`, auth));
  } catch (e) { toast(e.message, 'neg'); return; }
  if (!d || !cardEl.isConnected) return;
  const pan = $('[data-pan]', cardEl), lb = $('[data-lb]', cardEl), eye = $('[data-eye]', cardEl);
  const until = Date.now() + (d.visibleForMs || 30000);
  const paint = () => { if (d) lb.textContent = `Valid thru ${d.expiry} · CVV ${d.cvv} · hides in ${Math.max(0, Math.ceil((until - Date.now()) / 1000))}s`; };
  const onVis = () => { if (document.hidden) hide(); };
  const iv = setInterval(() => { if (!cardEl.isConnected || Date.now() >= until) hide(); else paint(); }, 1000);
  function hide() {
    clearInterval(iv); document.removeEventListener('visibilitychange', onVis);
    d = null; cardEl._hideDetails = null;
    pan.textContent = maskPan(card.last4); lb.textContent = 'Balance';
    if (eye) { eye.innerHTML = icon('i-eye-off', 'ic ic-sm'); eye.setAttribute('aria-label', 'Show card details'); }
  }
  pan.textContent = d.pan; paint();
  if (eye) { eye.innerHTML = icon('i-eye', 'ic ic-sm'); eye.setAttribute('aria-label', 'Hide card details'); }
  document.addEventListener('visibilitychange', onVis);
  cardEl._hideDetails = hide;
}

async function toggleFreeze(card, ctx) {
  const freeze = card.status === 'active';
  const ok = await dialog(freeze
    ? { icon: 'i-lock', title: 'Freeze this card?', text: `Payments with card ending ${card.last4} will be declined until you unfreeze it.`, confirm: 'Freeze', confirmCls: 'btn-danger' }
    : { icon: 'i-lock', tone: 'green', title: 'Unfreeze this card?', text: `Card ending ${card.last4} will work again for payments.`, confirm: 'Unfreeze', confirmCls: 'btn-green' });
  if (!ok) return;
  try {
    const r = await authorize({ title: freeze ? 'Freeze card' : 'Unfreeze card', subtitle: 'Confirm with your 6-digit banking PIN', processing: freeze ? 'Freezing your card' : 'Unfreezing your card' },
      auth => api.post(`/api/cards/${card.id}/${freeze ? 'freeze' : 'unfreeze'}`, auth));
    if (!r) return;
    toast(freeze ? `Card ending ${card.last4} is frozen` : `Card ending ${card.last4} works again`, 'pos');
    ctx.refresh();
  } catch (e) { toast(e.message, 'neg'); }
}

async function orderPhysical() {
  const ok = await dialog({ icon: 'i-card', tone: 'lime', title: 'Order a physical card?', text: 'Free delivery to your registered address in 5 to 7 business days. Activate it in the app when it arrives.', confirm: 'Order card', confirmCls: 'btn-green' });
  if (!ok) return;
  try {
    const c = await authorize({ title: 'Order a physical card', subtitle: 'Confirm with your 6-digit banking PIN', processing: 'Ordering your card' }, auth => api.post('/api/cards/order-physical', auth));
    if (!c) return;
    toast('Card ordered. It arrives in 5 to 7 business days.', 'pos');
    go(`/cards/${c.id}`);
  } catch (e) { toast(e.message, 'neg'); }
}

/** Kit PIN dots + keypad in a bottom sheet. Resolves with 6 digits, or null when dismissed. */
function pinSheet({ title, subtitle, error = '' }) {
  return new Promise(resolve => {
    let pin = '', done = false;
    const finish = v => { if (done) return; done = true; resolve(v); };
    const s = sheet(`<div class="stack" style="align-items:center;text-align:center">
        <div style="font-size:16px;font-weight:500">${esc(title)}</div><div class="faint" style="font-size:12px;margin-top:4px">${esc(subtitle)}</div>
        <div class="pin-dots${error ? ' shake' : ''}" data-dots style="margin-top:20px"><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <div data-msg style="font-size:11px;min-height:16px;margin-top:10px;color:var(--red-400)" aria-live="assertive">${esc(error)}</div></div>
      <div class="keypad" data-pad style="margin-top:8px"></div>
      <button type="button" class="btn btn-ghost btn-block" data-cancel style="margin-top:6px">Cancel</button>`, { onClose: () => finish(null) });
    const dots = $$('[data-dots] i', s.el);
    keypad($('[data-pad]', s.el), k => {
      if (done || pin.length === 6) return;
      if (k === 'del') pin = pin.slice(0, -1); else if (/^\d$/.test(k)) pin += k;
      dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
      if (pin.length === 6) setTimeout(() => { const v = pin; finish(v); s.close(); }, 140);
    }, { bio: false });
    $('[data-cancel]', s.el).onclick = () => { finish(null); s.close(); };
  });
}
/** New card PIN + confirmation. Resolves with the PIN or null. */
async function newCardPin(title) {
  let err = '';
  for (;;) {
    const a = await pinSheet({ title, subtitle: 'Choose 6 digits for ATMs and card terminals', error: err });
    if (a === null) return null;
    if (weakPin(a)) { err = 'Avoid repeated or sequential digits.'; continue; }
    const b = await pinSheet({ title: 'Confirm card PIN', subtitle: 'Enter the same 6 digits again' });
    if (b === null) return null;
    if (a !== b) { err = 'The PINs did not match. Try again.'; continue; }
    return a;
  }
}

async function changePin(card, ctx) {
  const newPin = await newCardPin(card.hasPin ? 'New card PIN' : 'Set a card PIN');
  if (!newPin) return;
  try {
    const r = await authorize({ title: 'Confirm with your banking PIN', subtitle: 'Your 6-digit app PIN, not the new card PIN', processing: 'Updating card PIN' },
      auth => api.post(`/api/cards/${card.id}/pin`, { newPin, ...auth }));
    if (!r) return;
    toast('Card PIN updated', 'pos');
    ctx.refresh();
  } catch (e) { toast(e.message, 'neg'); }
}

/** Activation proves you hold the card: its full 16-digit number (the app only ever shows the last
 *  4 and will not reveal the rest before activation), then a new card PIN, then the banking PIN. */
const groupPan = v => v.replace(/(\d{4})(?=\d)/g, '$1 ');
function askCardNumber(card, error = '', value = '') {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; resolve(v); };
    const s = sheet(`<div style="font-size:16px;font-weight:500">Activate your card</div>
      <div class="faint" style="font-size:12px;margin-top:4px">Enter the 16-digit number printed on the card we sent you.</div>
      <div data-sandbox></div>
      <form data-form class="stack gap-12" style="margin-top:16px" novalidate>
        <label class="field${error ? ' is-error' : ''}"><span class="field-label">Card number</span><div class="input-wrap">${icon('i-card')}<input class="input num" name="cardNumber" inputmode="numeric" maxlength="19" autocomplete="off" placeholder="0000 0000 0000 0000" value="${esc(groupPan(value))}"></div><span class="field-help" data-help>${esc(error || 'Next you will set a 6-digit card PIN.')}</span></label>
        <button class="btn btn-lime btn-block btn-lg">Continue</button>
        <button type="button" class="btn btn-ghost btn-block" data-cancel>Cancel</button>
      </form>`, { onClose: () => finish(null) });
    const input = $('input', s.el);
    setTimeout(() => input.focus(), 350);
    // Sandbox: no plastic card is posted, so show the number "printed on it" (like sandbox codes).
    if (S.config.sandbox) api.post(`/api/sandbox/card-letter/${card.id}`).then(r => {
      const box = $('[data-sandbox]', s.el);
      if (box) box.innerHTML = `<div class="alert info" style="margin-top:12px">${icon('i-info')}<div><div class="alert-title">Sandbox card</div>No card is posted in the sandbox. The number printed on it is <b class="num" style="font-weight:500;color:var(--text)">${esc(groupPan(r.cardNumber))}</b>.</div></div>`;
    }).catch(() => {});
    input.oninput = () => { input.value = groupPan(input.value.replace(/\D/g, '').slice(0, 16)); };
    $('[data-form]', s.el).onsubmit = e => {
      e.preventDefault();
      const v = input.value.replace(/\D/g, '');
      if (v.length !== 16) { input.closest('.field').classList.add('is-error'); $('[data-help]', s.el).textContent = 'Enter all 16 digits.'; return; }
      finish(v);
    };
    $('[data-cancel]', s.el).onclick = () => { finish(null); s.close(); };
  });
}
async function activateFlow(card, ctx) {
  let cardNumber = await askCardNumber(card);
  if (!cardNumber) return;
  const cardPin = await newCardPin('Set a card PIN');
  if (!cardPin) return;
  for (;;) {
    try {
      const r = await authorize({ title: 'Confirm with your banking PIN', subtitle: 'Your 6-digit app PIN, not the new card PIN', processing: 'Activating your card' },
        auth => api.post(`/api/cards/${card.id}/activate`, { cardNumber, cardPin, ...auth }));
      if (!r) return;
      toast(`Card ending ${card.last4} is active`, 'pos');
      ctx.refresh();
      return;
    } catch (e) {
      if (e.code === 'card_number_mismatch') { cardNumber = await askCardNumber(card, e.message, cardNumber); if (!cardNumber) return; continue; }
      toast(e.message, 'neg');
      return;
    }
  }
}

const REPLACE = {
  damaged: c => ({ icon: 'i-refresh', tone: 'lime', title: 'Replace this card?', text: `Card ending ${c.last4} stops working now and we issue a new ${kindWord(c)} card${c.kind === 'physical' ? ', delivered in 5 to 7 business days' : ''}. Your controls carry over.`, confirm: 'Replace card', confirmCls: 'btn-danger' }),
  lost: c => ({ icon: 'i-alert', title: 'Report card lost?', text: `Card ending ${c.last4} will be blocked permanently and cannot be unblocked. We issue a new card right away.`, confirm: 'Block card', confirmCls: 'btn-danger' }),
  stolen: c => ({ icon: 'i-shield', title: 'Report card stolen?', text: `Card ending ${c.last4} will be blocked permanently. If you see payments you did not make, report them from the transaction.`, confirm: 'Block card', confirmCls: 'btn-danger' })
};
function replaceSheet(card, { only } = {}) {
  const opts = [
    ['damaged', 'i-refresh', '', "It's damaged", 'Old card stops working, controls carry over'],
    ['lost', 'i-alert', 'amber', 'I lost it', 'Block it now and get a new card'],
    ['stolen', 'i-shield', 'red soft-red', 'It was stolen', 'Block it now and get a new card']
  ].filter(o => (!only || only.includes(o[0])) && !(o[0] === 'damaged' && card.kind === 'virtual'));
  const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">${only ? 'Report lost or stolen' : 'Replace card'}</div><div class="list">
    ${opts.map(o => `<button type="button" class="setting" data-reason="${o[0]}" style="text-align:left;color:inherit;cursor:pointer"><span class="tile ${o[2]}">${icon(o[1])}</span><div style="flex:1"><div class="t">${o[3]}</div><div class="s">${o[4]}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`).join('')}
    </div><button type="button" class="btn btn-ghost btn-block" style="margin-top:10px" data-cancel>Cancel</button>`);
  $('[data-cancel]', s.el).onclick = () => s.close();
  s.el.onclick = e => { const b = e.target.closest('[data-reason]'); if (b) replaceCard(card, b.dataset.reason); };
}
async function replaceCard(card, reason) {
  if (!await dialog(REPLACE[reason](card))) return;
  try {
    const next = await authorize({ title: reason === 'damaged' ? 'Replace card' : 'Block card', subtitle: 'Confirm with your 6-digit banking PIN', processing: reason === 'damaged' ? 'Ordering your replacement' : 'Blocking your card' },
      auth => api.post(`/api/cards/${card.id}/replace`, { reason, ...auth }));
    if (!next) return;
    toast(reason === 'damaged' ? `New card ending ${next.last4} is on the way` : `Card blocked. Your new card ends ${next.last4}.`, 'pos');
    go(`/cards/${next.id}`, { replace: true });
  } catch (err) { toast(err.message, 'neg'); }
}

/** Sandbox: run a card authorization through the card network rules. */
function simulateSheet(card, accounts) {
  let channel = 'online';
  const avail = balanceFor(card, accounts);
  const s = sheet(`<div style="font-size:16px;font-weight:500">Simulate a card payment</div>
    <div class="faint" style="font-size:12px;margin-top:4px">Sandbox only. Runs the card network checks on card ending ${esc(card.last4)}.</div>
    <form data-form class="stack gap-12" style="margin-top:14px" novalidate>
      <label class="field" data-f="amount"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-dollar')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00" autocomplete="off"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help" data-help>Available ${peso(avail)}</span></label>
      <label class="field"><span class="field-label">Merchant name</span><div class="input-wrap">${icon('i-cart')}<input class="input" name="merchant" maxlength="40" value="Online store" autocomplete="off"></div></label>
      <div class="field"><span class="field-label" id="simCh">Channel</span><div class="segmented" role="group" aria-labelledby="simCh">
        <button type="button" class="is-active" data-ch="online" aria-pressed="true">Online</button><button type="button" data-ch="contactless" aria-pressed="false">Contactless</button><button type="button" data-ch="atm" aria-pressed="false">ATM</button></div></div>
      <label class="switch"><input type="checkbox" name="international"><span class="track"></span>International merchant</label>
      <button class="btn btn-green btn-block btn-lg" data-pay>Pay</button>
      <button type="button" class="btn btn-ghost btn-block" data-cancel>Cancel</button>
    </form>`);
  const f = $('[data-form]', s.el), amt = f.elements.amount, help = $('[data-help]', s.el), field = $('[data-f="amount"]', s.el), pay = $('[data-pay]', s.el);
  const key = newKey('sim');
  const sync = () => { const m = parseMoney(amt.value); pay.textContent = m ? `Pay ${peso(m)}` : 'Pay'; field.classList.remove('is-error'); help.textContent = `Available ${peso(avail)}`; };
  amt.oninput = sync;
  $$('[data-ch]', s.el).forEach(b => b.onclick = () => {
    channel = b.dataset.ch;
    $$('[data-ch]', s.el).forEach(x => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-pressed', x === b); });
  });
  $('[data-cancel]', s.el).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const m = parseMoney(amt.value);
    if (!m) { field.classList.add('is-error'); help.textContent = 'Enter an amount, for example 250.00'; return; }
    pay.disabled = true; pay.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>Authorizing';
    try {
      const tx = await api.post('/api/sandbox/card-purchase', { cardId: card.id, amount: decStr(m), merchant: f.elements.merchant.value.trim() || 'Online store', channel, international: f.elements.international.checked }, { idem: key });
      s.close();
      showResult(tx, { title: 'Card payment approved', doneTo: `/cards/${card.id}` });
    } catch (err) {
      pay.disabled = false; sync();
      if (err.code === 'card_declined') toast(`Declined: ${err.message}`, 'neg');
      else { field.classList.add('is-error'); help.textContent = err.message; toast(err.message, 'neg'); }
    }
  };
}

// ----- /cards ------------------------------------------------------------------------------
route('/cards', {
  nav: 1,
  loading: () => `${topbar('Cards', { back: false })}<div class="sk" style="height:172px;border-radius:24px"></div><div class="grid grid-3" style="gap:6px;margin-top:10px"><div class="sk" style="height:66px;border-radius:18px"></div><div class="sk" style="height:66px;border-radius:18px"></div><div class="sk" style="height:66px;border-radius:18px"></div></div><div class="sk" style="height:172px;border-radius:24px;margin-top:18px"></div>`,
  async render(ctx) {
    const [cards, accounts] = await Promise.all([api.get('/api/cards'), api.get('/api/accounts')]);
    ctx.cards = cards; ctx.accounts = accounts;
    const hero = cards.find(c => c.status === 'active') || null;
    ctx.hero = hero;
    const others = cards.filter(c => c !== hero);
    const hasPhysical = cards.some(c => c.kind === 'physical' && !['blocked', 'replaced'].includes(c.status));
    const toActivate = cards.filter(canActivate);
    let recent = [];
    if (hero) { try { recent = (await api.get(`/api/cards/${hero.id}/transactions`)).slice(0, 4); } catch { recent = []; } }
    ctx.recent = recent;

    if (!cards.length) {
      return `${topbar('Cards', { back: false })}<div style="margin-top:30px">${emptyState({ il: 'ml-empty-portfolio', title: 'No cards yet', text: 'Order a physical debit card linked to your main account.', action: '<button class="btn btn-lime btn-sm" data-order>Order a physical card</button>' })}</div>`;
    }
    const heroHtml = hero ? `
      ${cardHtml(hero, balanceFor(hero, accounts), { hero: true, eye: true })}
      <div class="row gap-6" style="margin-top:10px">${statusTag(hero)}${kindTag(hero)}<span class="faint ml-auto num" style="font-size:11px">Expires ${esc(hero.expiry)}</span></div>
      <div class="actions" style="margin-top:10px">
        <button class="action" data-freeze><span class="ab">${icon('i-lock')}</span>Freeze</button>
        <button class="action" data-details><span class="ab">${icon('i-eye')}</span>Details</button>
        <button class="action" data-go="/cards/${esc(hero.id)}"><span class="ab">${icon('i-settings')}</span>Manage</button>
      </div>
      <div class="grid grid-2" style="gap:8px;margin-top:8px">
        <div class="mini"><span class="sq">${icon('i-card')}</span><div><div class="lb">Spent today</div><div class="v num">${peso(hero.spentTodayMinor)}</div></div></div>
        <div class="mini"><span class="sq">${icon('i-sliders')}</span><div><div class="lb">Daily limit</div><div class="v num">${peso(hero.controls.dailyLimitMinor, 0)}</div></div></div>
      </div>` : `<div class="alert warn">${icon('i-alert')}<div><div class="alert-title">No active card</div>Unfreeze or activate a card below to start paying.</div></div>`;
    return `${topbar('Cards', { back: false })}
      ${heroHtml}
      ${toActivate.map(c => `<div class="alert info" style="margin-top:12px">${icon('i-info')}<div style="flex:1"><div class="alert-title">Your card ending ${esc(c.last4)} is on its way</div>Activate it when it arrives to set your card PIN.</div><button class="btn btn-dark btn-xs" data-go="/cards/${esc(c.id)}">Activate</button></div>`).join('')}
      ${others.length ? `<div class="m-sec"><h4>${hero ? 'Other cards' : 'Your cards'}</h4></div>
        <div class="stack gap-12">${others.map(c => `<div>${cardHtml(c, balanceFor(c, accounts), { link: true })}<div class="row gap-6" style="margin-top:8px">${statusTag(c)}${kindTag(c)}${c.blockReason ? `<span class="faint" style="font-size:11px">Reported ${esc(c.blockReason)}</span>` : ''}</div></div>`).join('')}</div>` : ''}
      ${!hasPhysical ? `<div class="m-card" style="margin-top:14px"><div class="row gap-10"><span class="tile lime">${icon('i-card')}</span><div style="flex:1"><div style="font-size:13px;font-weight:500">Get a physical card</div><div class="faint" style="font-size:11px">Pay in stores and withdraw cash. Free delivery.</div></div><button class="btn btn-white btn-xs" data-order>Order</button></div></div>` : ''}
      ${hero ? `<div class="m-sec"><h4>Recent card payments</h4><button data-go="/cards/${esc(hero.id)}">See all</button></div>
        ${recent.length ? `<div class="list">${recent.map(txRow).join('')}</div>` : emptyState({ il: 'ml-no-activity', title: 'No card payments yet', text: `Payments with card ending ${hero.last4} will show up here.` })}` : ''}`;
  },
  mount(ctx) {
    const hero = ctx.hero;
    $$('[data-order]', ctx.el).forEach(b => b.onclick = orderPhysical);
    if (!hero) return;
    const cardEl = $(`[data-card="${esc(hero.id)}"]`, ctx.el);
    $('[data-eye]', cardEl).onclick = e => { e.stopPropagation(); revealCard(cardEl, hero); };
    $('[data-details]', ctx.el).onclick = () => revealCard(cardEl, hero);
    $('[data-freeze]', ctx.el).onclick = () => toggleFreeze(hero, ctx);
  }
});

// ----- /cards/:id --------------------------------------------------------------------------
const CONTROLS = [
  ['online', 'i-cart', 'Online payments', 'Shops, apps and subscriptions'],
  ['international', 'i-globe', 'International payments', 'Merchants outside the Philippines'],
  ['contactless', 'i-contactless', 'Contactless payments', 'Tap to pay at terminals'],
  ['atm', 'i-cash-out', 'ATM withdrawals', 'Cash from any ATM', 'physical']
];
const LIMIT_MAX = 100000, LIMIT_STEP = 100, LIMIT_MIN = 100; // pesos

route('/cards/:id', {
  title: 'Card settings',
  async render(ctx) {
    const id = encodeURIComponent(ctx.params.id);
    const [card, txs, accounts] = await Promise.all([api.get(`/api/cards/${id}`), api.get(`/api/cards/${id}/transactions`), api.get('/api/accounts')]);
    ctx.card = card; ctx.accounts = accounts;
    const blocked = ['blocked', 'replaced'].includes(card.status);
    const activatable = canActivate(card);
    const title = `${card.kind === 'virtual' ? 'Virtual' : 'Physical'} card`;
    const limitPesos = Math.round(card.controls.dailyLimitMinor / 100);
    const p = Math.min(100, (limitPesos - LIMIT_MIN) / (LIMIT_MAX - LIMIT_MIN) * 100);
    const pinRow = card.kind === 'physical' && ['active', 'frozen'].includes(card.status);
    const alert = card.status === 'frozen' ? `<div class="alert warn" style="margin-top:12px">${icon('i-lock')}<div><div class="alert-title">This card is frozen</div>Payments and withdrawals are declined until you unfreeze it.</div></div>`
      : blocked ? `<div class="alert neg" style="margin-top:12px">${icon('i-x')}<div style="flex:1"><div class="alert-title">This card is permanently blocked</div>${card.blockReason ? `Reported ${esc(card.blockReason)}. ` : ''}It cannot be used again.</div><button class="btn btn-dark btn-xs" data-go="/cards">My cards</button></div>`
      : activatable ? `<div class="alert info" style="margin-top:12px">${icon('i-info')}<div><div class="alert-title">Activate when it arrives</div>Delivery takes 5 to 7 business days. You will need the 16-digit number printed on the card and your banking PIN.</div></div>` : '';
    const first = card.status === 'active' ? ['data-freeze', 'i-lock', 'Freeze'] : card.status === 'frozen' ? ['data-freeze', 'i-lock', 'Unfreeze'] : activatable ? ['data-activate', 'i-check', 'Activate'] : null;
    return `${topbar(title)}
      ${cardHtml(card, balanceFor(card, accounts), { hero: card.status === 'active', eye: !blocked })}
      <div class="row gap-6" style="margin-top:10px">${statusTag(card)}${kindTag(card)}<span class="faint ml-auto num" style="font-size:11px">Expires ${esc(card.expiry)}</span></div>
      ${alert}
      ${!blocked ? `<div class="actions" style="margin-top:12px">
        ${first ? `<button class="action" ${first[0]}><span class="ab">${icon(first[1])}</span>${first[2]}</button>` : ''}
        <button class="action" data-details><span class="ab">${icon('i-eye')}</span>Details</button>
        <button class="action" data-replace><span class="ab">${icon('i-refresh')}</span>Replace</button>
      </div>` : ''}
      ${!blocked ? `<div class="m-sec"><h4>Payment controls</h4></div>
      <div class="group-list">${CONTROLS.filter(c => !c[4] || card.kind === c[4]).map(c => `<div class="setting"><span class="tile">${icon(c[1])}</span><div style="flex:1"><div class="t" id="ctl-${c[0]}">${c[2]}</div><div class="s">${c[3]}</div></div><label class="switch"><input type="checkbox" data-ctl="${c[0]}" aria-labelledby="ctl-${c[0]}"${card.controls[c[0]] ? ' checked' : ''}><span class="track"></span></label></div>`).join('')}</div>
      <div class="m-sec"><h4>Daily limit</h4></div>
      <div class="m-card">
        <div class="field"><span class="field-label row"><span id="limLbl">Daily card limit</span><span class="ml-auto num" id="limVal" style="color:var(--text)">${peso(limitPesos * 100, 0)}</span></span>
          <input type="range" class="range" id="lim" min="${LIMIT_MIN}" max="${LIMIT_MAX}" step="${LIMIT_STEP}" value="${limitPesos}" style="--p:${p}%;margin-top:6px" aria-labelledby="limLbl" aria-valuetext="${peso(limitPesos * 100, 0)}">
          <span class="field-help" id="limHelp">Spent today ${peso(card.spentTodayMinor)} · set from ₱100 to ₱100,000</span></div>
        <p class="faint" style="font-size:11px;margin-top:8px">This limit is for this card only. Your overall daily limit for all card purchases together is in <a href="#/limits" data-go="/limits">Transaction limits</a>; a payment must fit both.</p>
      </div>
      <div class="m-sec"><h4>Security</h4></div>
      <div class="group-list">
        ${pinRow ? `<button type="button" class="setting" data-pin style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile">${icon('i-lock')}</span><div style="flex:1"><div class="t">${card.hasPin ? 'Change card PIN' : 'Set card PIN'}</div><div class="s">${card.hasPin ? 'Used at ATMs and card terminals' : 'Needed at ATMs and card terminals'}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>` : ''}
        ${card.kind === 'physical' ? `<button type="button" class="setting" data-damaged style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile">${icon('i-refresh')}</span><div style="flex:1"><div class="t">Replace damaged card</div><div class="s">Get a new card, controls carry over</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>` : ''}
        <button type="button" class="setting" data-lost style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile red">${icon('i-shield')}</span><div style="flex:1"><div class="t" style="color:var(--red-400)">Report lost or stolen</div><div class="s">Block this card permanently</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>
      </div>` : ''}
      ${S.config.sandbox ? `<div class="m-sec"><h4>Sandbox</h4></div><button type="button" class="btn btn-dark btn-block" data-sim>${icon('i-card', 'ic ic-sm')}Simulate a card payment</button>` : ''}
      <div class="m-sec"><h4>Card transactions</h4></div>
      ${txs.length ? `<div class="list">${txs.map(txRow).join('')}</div>` : emptyState({ il: 'ml-no-activity', title: 'No card payments yet', text: `Payments with card ending ${card.last4} will show up here.` })}`;
  },
  mount(ctx) {
    const card = ctx.card, el = ctx.el;
    const cardEl = $(`[data-card="${esc(card.id)}"]`, el);
    const eye = $('[data-eye]', cardEl);
    if (eye) eye.onclick = () => revealCard(cardEl, card);
    const on = (sel, fn) => $$(sel, el).forEach(b => b.onclick = fn);
    on('[data-details]', () => revealCard(cardEl, card));
    on('[data-freeze]', () => toggleFreeze(card, ctx));
    on('[data-activate]', () => activateFlow(card, ctx));
    on('[data-replace]', () => replaceSheet(card));
    on('[data-damaged]', () => replaceCard(card, 'damaged'));
    on('[data-lost]', () => replaceSheet(card, { only: ['lost', 'stolen'] }));
    on('[data-pin]', () => changePin(card, ctx));
    on('[data-sim]', () => simulateSheet(card, ctx.accounts));

    // Payment controls save immediately. Turning one OFF is one tap (fast reaction to fraud);
    // turning one ON or raising the limit widens what the card can do, so it needs the PIN.
    const saveControls = (patch, loosen, what) => loosen
      ? authorize({ title: 'Confirm with your PIN', subtitle: what, processing: 'Updating your card' }, auth => api.patch(`/api/cards/${card.id}/controls`, { ...patch, ...auth }))
      : api.patch(`/api/cards/${card.id}/controls`, patch);
    $$('[data-ctl]', el).forEach(input => input.onchange = async () => {
      const k = input.dataset.ctl, v = input.checked;
      const name = CONTROLS.find(c => c[0] === k)[2];
      input.disabled = true;
      try {
        const r = await saveControls({ [k]: v }, v, `Turn on ${name.toLowerCase()}`);
        if (!r) input.checked = !v;                // PIN dismissed: nothing changed
        else { card.controls = r.controls; toast(`${name} ${v ? 'on' : 'off'}`, 'pos'); }
      } catch (e) { input.checked = !v; toast(e.message, 'neg'); }
      input.disabled = false;
    });

    // daily limit range: live label while dragging, save on release
    const lim = $('#lim', el);
    if (lim) {
      const val = () => Math.max(LIMIT_MIN, +lim.value);
      const paint = () => { const v = val(); lim.style.setProperty('--p', ((v - LIMIT_MIN) / (LIMIT_MAX - LIMIT_MIN) * 100) + '%'); $('#limVal', el).textContent = peso(v * 100, 0); lim.setAttribute('aria-valuetext', peso(v * 100, 0)); };
      lim.oninput = paint;
      // A drag ends with one change event; arrow keys fire one per press, so changes are collected
      // and saved once, 700 ms after the last one (audit L21).
      let saveTimer = null, saving = false;
      lim.onchange = () => { paint(); clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); };
      ctx.onLeave(() => clearTimeout(saveTimer));
      const save = async () => {
        if (saving || !lim.isConnected) return;
        const prev = card.controls.dailyLimitMinor, next = val() * 100;
        if (next === prev) return;
        saving = true; lim.disabled = true;
        try {
          const r = await saveControls({ dailyLimitMinor: next }, next > prev, `Raise the daily card limit to ${peso(next, 0)}`);
          if (!r) { lim.value = Math.round(prev / 100); paint(); return; }
          card.controls = r.controls;
          toast(`Daily limit set to ${peso(next, 0)}`, 'pos');
        } catch (e) {
          lim.value = Math.round(prev / 100); paint();
          toast(e.message, 'neg');
        } finally { saving = false; lim.disabled = false; }
      };
    }
  }
});
