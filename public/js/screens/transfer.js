// Money transfer: hub, own accounts, Averon user, InstaPay / PESONet, saved beneficiaries,
// recipient verification, amount entry (kit keypad), review (kit "Send money" screen with
// pay-sheet), PIN / biometric authorization, processing and result.
import { route, api, S, go, goRoot, topbar, toast, authorize, dialog, sheet } from '../app.js';
import { $, $$, icon, esc, peso, amtText, keypad, initials, emptyState, meta } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

const F = () => (S.flow.send ||= {});
const reset = (o = {}) => { S.flow.send = { ...o }; return S.flow.send; };
const opts = async () => (S.cache.tOpts ||= await api.get('/api/transfers/options'));
const accounts = async () => (await api.get('/api/accounts')).filter(a => a.status === 'active');
const fieldErr = (el, name, msg) => { const f = $(`[name="${name}"]`, el)?.closest('.field'); if (!f) return toast(msg, 'neg'); f.classList.add('is-error'); let h = $('.field-help', f); if (!h) { h = document.createElement('span'); h.className = 'field-help'; f.appendChild(h); } h.textContent = msg; };
const clearErrs = el => $$('.field.is-error', el).forEach(f => f.classList.remove('is-error'));
const AV = ['', 'v', 'o', 'c'];
const avCls = s => AV[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];

// ----- scheduling helpers ---------------------------------------------------------------------------
// Dates are calendar days in the bank's time zone (Asia/Manila, UTC+8, no daylight saving), whatever
// the device's zone: a transfer "on the 15th" goes out at 08:00 Manila time on the 15th (audit L37).
export const ymdManila = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
export const at8 = ymd => Date.parse(ymd + 'T08:00:00+08:00');
const ymdLocal = ymdManila;
const fmtDay = t => new Date(t).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' });
const FREQ = { once: 'One time', weekly: 'Every week', monthly: 'Every month' };
/** f.sched = null (send now) or { frequency, start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' | null } */
const whenText = sc => !sc ? 'Send now' : sc.frequency === 'once' ? `Once on ${fmtDay(at8(sc.start))}` : `${FREQ[sc.frequency]} from ${fmtDay(at8(sc.start))}${sc.end ? ` to ${fmtDay(at8(sc.end))}` : ''}`;
function whenSheet(current, onDone) {
  const tomorrow = ymdLocal(Date.now() + 864e5);
  const sc = current ? { ...current } : { frequency: null, start: tomorrow, end: null };
  const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:4px">When to send</div><div class="faint" style="font-size:12px;margin-bottom:14px">Scheduled transfers go out at 8:00 AM. We remind you the day before.</div>
    <div class="segmented" id="freq"><button data-f="">Now</button><button data-f="once">Once</button><button data-f="weekly">Weekly</button><button data-f="monthly">Monthly</button></div>
    <div id="dates" style="margin-top:12px">
      <label class="field"><span class="field-label" id="startLbl">Date</span><div class="input-wrap">${icon('i-calendar')}<input class="input" type="date" id="start" min="${tomorrow}" max="${ymdLocal(Date.now() + 365 * 864e5)}" value="${esc(sc.start)}"></div></label>
      <div id="endWrap" style="margin-top:12px"><label class="check"><input type="checkbox" id="hasEnd"${sc.end ? ' checked' : ''}>Stop after a date</label>
        <label class="field" id="endField" style="margin-top:10px"${sc.end ? '' : ' hidden'}><span class="field-label">Last transfer on or before</span><div class="input-wrap">${icon('i-calendar')}<input class="input" type="date" id="end" min="${tomorrow}" value="${esc(sc.end || '')}"></div></label></div>
    </div>
    <button class="btn btn-lime btn-lg btn-block" style="margin-top:14px" id="whenDone">Done</button>`);
  const paint = () => {
    $$('#freq button', s.el).forEach(b => b.classList.toggle('is-active', (b.dataset.f || null) === sc.frequency));
    $('#dates', s.el).hidden = !sc.frequency;
    $('#endWrap', s.el).hidden = sc.frequency !== 'weekly' && sc.frequency !== 'monthly';
    $('#startLbl', s.el).textContent = sc.frequency === 'once' ? 'Send on' : 'First transfer';
  };
  $('#freq', s.el).onclick = e => { const b = e.target.closest('button'); if (!b) return; sc.frequency = b.dataset.f || null; paint(); };
  $('#hasEnd', s.el).onchange = e => { $('#endField', s.el).hidden = !e.target.checked; };
  $('#whenDone', s.el).onclick = () => {
    if (!sc.frequency) { s.close(); return onDone(null); }
    const start = $('#start', s.el).value;
    if (!start || start < tomorrow) return toast('Choose a date from tomorrow onward.', 'neg');
    let end = null;
    if (sc.frequency !== 'once' && $('#hasEnd', s.el).checked) {
      end = $('#end', s.el).value;
      if (!end) return toast('Choose the end date.', 'neg');
      if (end < start) return toast('The end date must be on or after the first transfer.', 'neg');
    }
    s.close(); onDone({ frequency: sc.frequency, start, end });
  };
  paint();
}

// ----- hub -------------------------------------------------------------------------------------
route('/send', {
  title: 'Send money',
  async render() {
    const [o, bens] = await Promise.all([opts(), api.get('/api/beneficiaries')]);
    const rails = { own: ['i-swap', 'amber', '/send/own'], lux: ['i-send', 'lime', '/send/lux'], instapay: ['i-bank', 'blue', '/send/bank?rail=instapay'], pesonet: ['i-bank', 'violet', '/send/bank?rail=pesonet'] };
    return `${topbar('Send money', { right: `<button class="ib" aria-label="Scan QR to pay" data-go="/qr/scan">${icon('i-scan')}</button>` })}
      <div class="m-sec" style="margin-top:4px"><h4>Saved recipients</h4><button data-go="/recipients">Manage</button></div>
      ${bens.length ? `<div class="hscroll">${bens.map(b => `<button class="stack" data-ben="${esc(b.id)}" style="align-items:center;gap:6px;width:72px;flex:none;border:0;background:none;color:var(--text);cursor:pointer;padding:0"><span class="avatar ${avCls(b.name)}">${esc(initials(b.nickname || b.name))}</span><span style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:72px">${esc(b.nickname || b.name)}</span></button>`).join('')}<button class="stack" data-go="/recipients/new" style="align-items:center;gap:6px;width:72px;flex:none;border:0;background:none;color:var(--text-2);cursor:pointer;padding:0"><span class="avatar g">${icon('i-plus')}</span><span style="font-size:11px">Add new</span></button></div>`
        : `<button class="setting" data-go="/recipients/new" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile lime">${icon('i-plus')}</span><div style="flex:1"><div class="t">Add a recipient</div><div class="s">Save people you pay often</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`}
      <div class="m-sec"><h4>Transfer to</h4></div>
      <div class="group-list">${o.rails.map(r => `<button class="setting" data-go="${rails[r.code][2]}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${rails[r.code][1]}">${icon(rails[r.code][0])}</span><div style="flex:1"><div class="t">${esc(r.name)}</div><div class="s">${esc(r.eta)} · ${r.feeMinor ? peso(r.feeMinor) + ' fee' : 'Free'}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`).join('')}
        <button class="setting" data-go="/qr/scan" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile cyan">${icon('i-scan')}</span><div style="flex:1"><div class="t">Scan a QR Ph code</div><div class="s">Pay people and merchants</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button></div>
      <div class="m-sec"><h4>Scheduled</h4></div>
      <button class="setting" data-go="/send/scheduled" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile amber">${icon('i-calendar')}</span><div style="flex:1"><div class="t">Scheduled transfers</div><div class="s">Repeating and future-dated transfers</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`;
  },
  mount(ctx) {
    // Every transfer started from the hub is a fresh flow: nothing (amount, schedule, purpose, note)
    // carries over from an abandoned one (audit M7).
    S.flow.send = null;
    $$('[data-ben]', ctx.el).forEach(b => b.onclick = async () => {
      const ben = (await api.get('/api/beneficiaries')).find(x => x.id === b.dataset.ben);
      reset({ rail: ben.rail, beneficiaryId: ben.id, recipient: { name: ben.nickname || ben.name, sub: `${ben.bankName} · ${ben.accountMasked}`, bankName: ben.bankName } });
      go('/send/amount');
    });
  }
});

// ----- own accounts ------------------------------------------------------------------------------
route('/send/own', {
  title: 'Between my accounts',
  async render() {
    const acc = await accounts();
    const f = F().rail === 'own' ? F() : reset({ rail: 'own' });
    f.sourceAccountId ||= acc[0]?.id; f.destAccountId ||= acc.find(a => a.id !== f.sourceAccountId)?.id;
    const pick = (name, sel) => `<div class="list">${acc.map(a => `<label class="setting" style="cursor:pointer"><span class="tile ${a.type === 'checking' ? 'blue' : 'lime'}">${icon(a.type === 'checking' ? 'i-bank' : 'i-target')}</span><div style="flex:1"><div class="t">${esc(a.nickname)}</div><div class="s num">${peso(a.availableMinor)} available · ${esc(a.number.slice(-4))}</div></div><span class="radio"><input type="radio" name="${name}" value="${esc(a.id)}"${a.id === sel ? ' checked' : ''}></span></label>`).join('')}</div>`;
    if (acc.length < 2) return `${topbar('Between my accounts')}${emptyState({ il: 'ml-empty-portfolio', title: 'You have one account', text: 'Create a savings goal to move money between accounts.', action: '<button class="btn btn-lime btn-sm" data-go="/savings/new">New goal</button>' })}`;
    return `${topbar('Between my accounts')}<div class="m-sec" style="margin-top:4px"><h4>From</h4></div>${pick('from', f.sourceAccountId)}<div class="m-sec"><h4>To</h4></div>${pick('to', f.destAccountId)}
      <button class="btn btn-lime btn-lg btn-block" style="margin-top:16px" id="next">Continue</button>`;
  },
  mount(ctx) {
    const n = $('#next', ctx.el); if (!n) return;
    n.onclick = async () => {
      const from = $('input[name=from]:checked', ctx.el)?.value, to = $('input[name=to]:checked', ctx.el)?.value;
      if (from === to) return toast('Choose two different accounts.', 'neg');
      const acc = await accounts(); const d = acc.find(a => a.id === to);
      // Keeps only what this screen chose: a fresh own-account transfer (audit M7).
      reset({ rail: 'own', sourceAccountId: from, destAccountId: to, beneficiaryId: null, recipient: { name: d.nickname, sub: `${S.config.brandName} · •••• ${d.number.slice(-4)}`, bankName: S.config.brandName } });
      go('/send/amount');
    };
  }
});

// ----- recipient entry (Averon user / other bank) ---------------------------------------------------
const recipientForm = (rail, banks) => rail === 'lux'
  ? `<div class="segmented" id="by" style="margin-bottom:12px"><button type="button" class="is-active" data-by="mobile">Mobile number</button><button type="button" data-by="account">Account number</button></div>
     <label class="field" data-f="mobile"><span class="field-label">Mobile number</span><div class="input-wrap">${icon('i-phone')}<input class="input num" name="mobile" inputmode="tel" placeholder="09XX XXX XXXX" autofocus></div></label>
     <label class="field" data-f="account" hidden><span class="field-label">${esc(S.config.brandName)} account number</span><div class="input-wrap">${icon('i-wallet')}<input class="input num" name="accountNumber" inputmode="numeric" maxlength="13" placeholder="13 digits"></div></label>`
  : `<label class="field"><span class="field-label">Bank or e-wallet</span><select class="input" name="bankCode"><option value="">Choose a bank</option>${banks.map(b => `<option value="${esc(b.code)}">${esc(b.name)}</option>`).join('')}</select></label>
     <label class="field" style="margin-top:12px"><span class="field-label">Account number</span><div class="input-wrap">${icon('i-wallet')}<input class="input num" name="accountNumber" inputmode="numeric" maxlength="16" placeholder="10 to 16 digits"></div></label>`;
/** onChange: called when the recipient changes (mode switch), so a verified name is never kept
 *  for a different number (audit M8). */
function wireRecipientForm(el, onChange = () => {}) {
  const by = $('#by', el);
  if (by) by.onclick = e => { const b = e.target.closest('button'); if (!b || b.classList.contains('is-active')) return; $$('button', by).forEach(x => x.classList.toggle('is-active', x === b)); $$('[data-f]', by.parentElement).forEach(f => { f.hidden = f.dataset.f !== b.dataset.by; }); by.dataset.v = b.dataset.by; onChange(); };
}
const verifiedHtml = v => `<div class="sum-row"><span class="avatar ${avCls(v.name)}">${esc(initials(v.name))}</span><div class="txn-main"><div class="txn-name">${esc(v.name)}</div><div class="txn-meta">${esc(v.bankName)} · ${esc(v.accountMasked)}</div></div><span class="tag tag-pos">Verified</span></div>`;
function readRecipient(el, rail) {
  if (rail === 'lux') {
    const mode = $('#by', el).dataset.v || 'mobile';
    const v = mode === 'mobile' ? $('[name=mobile]', el).value.replace(/[\s-]/g, '') : $('[name=accountNumber]', el).value.replace(/\D/g, '');
    if (mode === 'mobile' && !/^(09\d{9}|\+639\d{9})$/.test(v)) { fieldErr(el, 'mobile', 'Enter a valid mobile number (09XX XXX XXXX).'); return null; }
    if (mode === 'account' && !/^\d{13}$/.test(v)) { fieldErr(el, 'accountNumber', 'Account numbers have 13 digits.'); return null; }
    return mode === 'mobile' ? { rail, mobile: v } : { rail, accountNumber: v };
  }
  const bankCode = $('[name=bankCode]', el).value, accountNumber = $('[name=accountNumber]', el).value.replace(/\D/g, '');
  if (!bankCode) { fieldErr(el, 'bankCode', 'Choose a bank.'); return null; }
  if (!/^\d{10,16}$/.test(accountNumber)) { fieldErr(el, 'accountNumber', 'Enter 10 to 16 digits.'); return null; }
  return { rail, bankCode, accountNumber };
}
function recipientRoute(path, getRail) {
  route(path, {
    title: 'Recipient',
    async render(ctx) {
      const rail = getRail(ctx); const o = await opts(); const r = o.rails.find(x => x.code === rail);
      return `${topbar(rail === 'lux' ? `To a ${S.config.brandName} user` : rail === 'instapay' ? 'InstaPay transfer' : 'PESONet transfer')}
        ${rail !== 'lux' ? `<div class="alert info" style="margin-bottom:14px">${icon('i-info')}<div><div class="alert-title">${rail === 'instapay' ? 'Real-time, up to ₱50,000' : 'Batch transfer, no upper limit'}</div>${rail === 'instapay' ? 'Arrives in seconds, 24/7.' : 'Credited the same banking day if sent before the 3:00 PM cut-off; otherwise the next banking day.'} Fee ${peso(r.feeMinor)}.</div></div>` : ''}
        <form id="f" novalidate>${recipientForm(rail, o.banks)}
          <div id="verified" hidden style="margin-top:12px"></div>
          <label class="check" style="margin-top:14px"><input type="checkbox" name="save">Save as recipient</label>
          <label class="field" id="nick" hidden style="margin-top:10px"><span class="field-label">Nickname (optional)</span><input class="input" name="nickname" maxlength="30" placeholder="e.g. Mom"></label>
          <button class="btn btn-lime btn-lg btn-block" style="margin-top:16px" id="go">Verify recipient</button></form>`;
    },
    mount(ctx) {
      const rail = getRail(ctx); const el = ctx.el; let verified = null;
      const unverify = () => { verified = null; $('#verified', el).hidden = true; $('#verified', el).innerHTML = ''; $('#go', el).textContent = 'Verify recipient'; };
      wireRecipientForm(el, unverify);
      $('[name=save]', el).onchange = e => { $('#nick', el).hidden = !e.target.checked; };
      $$('input,select', el).forEach(i => i.addEventListener('input', () => { if (i.name !== 'nickname' && i.name !== 'save') unverify(); }));
      $('#f', el).onsubmit = async e => {
        e.preventDefault(); clearErrs(el);
        const body = readRecipient(el, rail); if (!body) return;
        const btn = $('#go', el); btn.disabled = true;
        try {
          if (!verified) {
            btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Verifying';
            verified = await api.post('/api/transfers/verify-recipient', body);
            $('#verified', el).innerHTML = verifiedHtml(verified);
            $('#verified', el).hidden = false; btn.textContent = 'Continue';
            return;
          }
          let beneficiaryId = null;
          if ($('[name=save]', el).checked) {
            // Saving a recipient needs the PIN. Cancelling the PIN still lets this transfer go ahead, unsaved.
            try { beneficiaryId = (await authorize({ title: 'Save this recipient', subtitle: 'Confirm with your 6-digit banking PIN', processing: 'Saving recipient' },
              auth => api.post('/api/beneficiaries', { ...body, nickname: $('[name=nickname]', el).value, ...auth })))?.id || null; }
            catch (err) { if (err.code !== 'beneficiary_exists') throw err; }
          }
          reset({ rail, beneficiaryId, target: beneficiaryId ? null : body, recipient: { name: verified.name, sub: `${verified.bankName} · ${verified.accountMasked}`, bankName: verified.bankName } });
          go('/send/amount');
        } catch (err) {
          const map = { invalid_account: 'accountNumber', recipient_not_found: rail === 'lux' && !body.accountNumber ? 'mobile' : 'accountNumber', invalid_mobile: 'mobile', own_account: rail === 'lux' && !body.accountNumber ? 'mobile' : 'accountNumber' };
          map[err.code] ? fieldErr(el, map[err.code], err.message) : toast(err.message, 'neg');
        } finally { btn.disabled = false; if (!verified) btn.textContent = 'Verify recipient'; }
      };
    }
  });
}
recipientRoute('/send/lux', () => 'lux');
recipientRoute('/send/bank', ctx => (ctx.query.rail === 'pesonet' ? 'pesonet' : 'instapay'));

// ----- amount entry (kit amount-input + quick amounts + keypad) ------------------------------------
route('/send/amount', {
  title: 'Amount',
  async render() {
    const f = F(); if (!f.rail) { go('/send', { replace: true }); return ''; }
    const [acc, o] = await Promise.all([accounts(), opts()]);
    const src = f.rail === 'own' ? acc.filter(a => a.id === f.sourceAccountId) : acc.filter(a => a.type !== 'goal');
    f.sourceAccountId = src.find(a => a.id === f.sourceAccountId)?.id || src[0]?.id;
    const s = src.find(a => a.id === f.sourceAccountId);
    const fee = f.rail === 'own' ? 0 : o.rails.find(r => r.code === f.rail).feeMinor;
    f.fee = fee; f.amount ||= '';
    return `${topbar('Send money')}
      <div class="sum-row"><span class="avatar ${avCls(f.recipient.name)}">${esc(initials(f.recipient.name))}</span><div class="txn-main"><div class="txn-name">${esc(f.recipient.name)}</div><div class="txn-meta">${esc(f.recipient.sub || '')}</div></div><button class="ib ib-sm ib-plain" aria-label="Change recipient" data-back>${icon('i-edit')}</button></div>
      <div class="amount-input num" style="margin-top:14px" aria-live="polite"><span class="cur">₱</span><span id="amt">0</span><span class="caret"></span></div>
      <div class="faint" id="hint" style="text-align:center;font-size:11.5px;min-height:16px">${fee ? `${peso(fee)} fee` : 'No fee'}</div>
      <div class="quick-amts" style="margin-top:8px">${[500, 1000, 5000, 10000].map(v => `<button class="chip" data-amt="${v}">₱${v.toLocaleString('en-PH')}</button>`).join('')}</div>
      ${f.rail !== 'own' ? `<button class="setting" id="srcBtn" style="width:100%;margin-top:12px;text-align:left;color:inherit;cursor:pointer"><span class="tile blue">${icon('i-bank')}</span><div style="flex:1"><div class="t">From ${esc(s.nickname)}</div><div class="s num">${peso(s.availableMinor)} available</div></div>${icon('i-chev-down', 'ic ic-sm faint')}</button>` : `<div class="faint num" style="text-align:center;font-size:11.5px;margin-top:10px">From ${esc(s.nickname)} · ${peso(s.availableMinor)} available</div>`}
      <button class="setting" id="whenBtn" style="width:100%;margin-top:8px;text-align:left;color:inherit;cursor:pointer"><span class="tile amber">${icon('i-calendar')}</span><div style="flex:1"><div class="t" id="whenText">${esc(whenText(f.sched))}</div><div class="s">${f.sched ? 'Change or send now instead' : 'Or schedule it, once or repeating'}</div></div>${icon('i-chev-down', 'ic ic-sm faint')}</button>
      <div class="row gap-8" style="margin-top:8px"><button class="chip" id="purposeBtn" style="flex:1;justify-content:center">${esc(f.purpose || 'Purpose')}${icon('i-chev-down', 'ic ic-sm')}</button><button class="chip" id="noteBtn" style="flex:1;justify-content:center">${icon('i-edit', 'ic ic-sm')}${esc(f.note ? 'Note added' : 'Add note')}</button></div>
      <div class="keypad" id="pad" style="margin-top:12px"></div>
      <button class="btn btn-lime btn-lg btn-block" style="margin-top:12px" id="next">Review</button>`;
  },
  async mount(ctx) {
    const f = F(); if (!f.rail) return;
    const acc = await accounts(); const o = await opts();
    const s = () => acc.find(a => a.id === f.sourceAccountId);
    const out = $('#amt', ctx.el), hint = $('#hint', ctx.el);
    const minor = () => Math.round(Number(f.amount || 0) * 100);
    const paint = () => {
      out.textContent = f.amount ? (f.amount.includes('.') ? Number(f.amount.split('.')[0]).toLocaleString('en-PH') + '.' + f.amount.split('.')[1] : Number(f.amount).toLocaleString('en-PH')) : '0';
      const m = minor(), tot = m + f.fee, av = s().availableMinor;
      hint.style.color = '';
      if (m && f.sched) hint.textContent = `${peso(tot)} each time${f.fee ? ` incl. ${peso(f.fee)} fee` : ''} · keep enough balance on the day`;
      else if (m && tot > av) { hint.textContent = `Not enough balance. Available ${peso(av)}`; hint.style.color = 'var(--red-400)'; }
      else if (f.rail === 'instapay' && m > 5_000_000) { hint.textContent = 'InstaPay is limited to ₱50,000 per transfer. Use PESONet for more.'; hint.style.color = 'var(--amber-500)'; }
      else hint.textContent = m ? `Total ${peso(tot)}${f.fee ? ` incl. ${peso(f.fee)} fee` : ''}` : (f.fee ? `${peso(f.fee)} fee` : 'No fee');
    };
    keypad($('#pad', ctx.el), k => {
      let a = f.amount || '';
      if (k === 'del') a = a.slice(0, -1);
      else if (k === '.') { if (!a.includes('.')) a = (a || '0') + '.'; }
      else if (/\d/.test(k)) { if (a.includes('.') && a.split('.')[1].length >= 2) return; if (a.replace('.', '').length >= 9) return; a = a === '0' ? k : a + k; }
      f.amount = a; paint();
    }, { bio: false, dot: true });
    $$('[data-amt]', ctx.el).forEach(b => b.onclick = () => { f.amount = b.dataset.amt; paint(); });
    paint();
    const sb = $('#srcBtn', ctx.el);
    if (sb) sb.onclick = () => {
      const list = acc.filter(a => a.type !== 'goal');
      const sh = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Send from</div><div class="list">${list.map(a => `<button class="setting" data-a="${esc(a.id)}" style="text-align:left;color:inherit;cursor:pointer"><span class="tile ${a.type === 'checking' ? 'blue' : 'lime'}">${icon(a.type === 'checking' ? 'i-bank' : 'i-target')}</span><div style="flex:1"><div class="t">${esc(a.nickname)}</div><div class="s num">${peso(a.availableMinor)} available</div></div>${a.id === f.sourceAccountId ? icon('i-check', 'ic ic-sm') : ''}</button>`).join('')}</div>`);
      sh.el.onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return; f.sourceAccountId = b.dataset.a; sh.close(); ctx.refresh(); };
    };
    $('#whenBtn', ctx.el).onclick = () => whenSheet(f.sched, sc => {
      f.sched = sc;
      $('#whenText', ctx.el).textContent = whenText(sc);
      $('#whenBtn .s', ctx.el).textContent = sc ? 'Change or send now instead' : 'Or schedule it, once or repeating';
      paint();
    });
    $('#purposeBtn', ctx.el).onclick = () => {
      const sh = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Purpose of transfer</div><div class="list">${o.purposes.map(p => `<label class="setting" style="cursor:pointer"><div style="flex:1" class="t">${esc(p)}</div><span class="radio"><input type="radio" name="pp" value="${esc(p)}"${p === f.purpose ? ' checked' : ''}></span></label>`).join('')}</div>`);
      sh.el.onchange = e => { f.purpose = e.target.value; sh.close(); $('#purposeBtn', ctx.el).innerHTML = esc(f.purpose) + icon('i-chev-down', 'ic ic-sm'); };
    };
    $('#noteBtn', ctx.el).onclick = () => {
      const sh = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Note to recipient</div><label class="field"><span class="field-label">Visible on your receipt</span><textarea class="input" id="noteIn" maxlength="80" placeholder="What's this for?">${esc(f.note || '')}</textarea></label><button class="btn btn-lime btn-block" style="margin-top:12px" id="noteSave">Save note</button>`);
      $('#noteIn', sh.el).focus();
      $('#noteSave', sh.el).onclick = () => { f.note = $('#noteIn', sh.el).value.trim(); sh.close(); $('#noteBtn', ctx.el).innerHTML = icon('i-edit', 'ic ic-sm') + (f.note ? 'Note added' : 'Add note'); };
    };
    $('#next', ctx.el).onclick = async e => {
      const m = minor();
      if (!m) return toast('Enter an amount.', 'neg');
      if (m < 100) return toast('The minimum transfer is ₱1.00.', 'neg');
      const btn = e.currentTarget; btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Checking';
      try {
        const body = { rail: f.rail, sourceAccountId: f.sourceAccountId, amount: (m / 100).toFixed(2), forSchedule: !!f.sched };
        if (f.beneficiaryId) body.beneficiaryId = f.beneficiaryId; else if (f.rail === 'own') body.destAccountId = f.destAccountId; else Object.assign(body, f.target);
        f.quote = await api.post('/api/transfers/quote', body);
        f.key = newKey('tr');
        go('/send/review');
      } catch (err) { toast(err.message, 'neg'); hint.textContent = err.message; hint.style.color = 'var(--red-400)'; }
      finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Review'; } }
    };
  }
});

// ----- review (kit "Send money" reference screen) ---------------------------------------------------
route('/send/review', {
  cls: 'no-nav dot-grid',
  render() {
    const f = F(), q = f.quote; if (!q) { go('/send', { replace: true }); return ''; }
    const now = Date.now();
    return `${topbar('Send money', { right: `<button class="ib" aria-label="Notifications" data-go="/notifications">${icon('i-bell')}</button>` })}
      <div class="stack" style="align-items:center;margin-top:18px">
        <span class="avatar avatar-xl ${avCls(f.recipient.name)}">${esc(initials(f.recipient.name))}</span>
        <div class="faint" style="font-size:12px;margin-top:16px">${esc(q.recipient.bankName)} · ${esc(q.recipient.accountMasked)}</div>
        <div style="font-size:15px;font-weight:500">${esc(q.recipient.name)}</div>
        <div class="num" style="font-size:34px;font-weight:500;letter-spacing:-.02em;margin-top:6px">${peso(q.amountMinor)}</div>
        <button class="chip" style="margin-top:10px;height:30px" data-back>${icon('i-edit', 'ic ic-sm')}Edit amount</button>
        <div class="faint" style="font-size:11px;margin-top:10px" id="exp">${f.purpose ? esc(f.purpose) + ' · ' : ''}${f.sched ? esc(whenText(f.sched)) : `${esc(q.eta)} · balance after ${peso(q.availableAfterMinor)}`}</div>
      </div>
      <div class="pay-sheet">
        <div class="list">
          ${f.sched ? `<div class="sum-row"><span class="tile amber">${icon('i-calendar')}</span><div class="txn-main"><div class="txn-name">${esc(FREQ[f.sched.frequency])}</div><div class="txn-meta">${f.sched.frequency === 'once' ? 'On' : 'First on'} ${esc(fmtDay(at8(f.sched.start)))}, 8:00 AM${f.sched.end ? ` · ends ${esc(fmtDay(at8(f.sched.end)))}` : f.sched.frequency === 'once' ? '' : ' · until you cancel'}</div></div></div>` : ''}
          <div class="sum-row"><span class="tile green">${icon('i-send')}</span><div class="txn-main"><div class="txn-name">Send amount</div><div class="txn-meta">${f.sched ? 'Each transfer' : meta(now)}</div></div><span class="amt num">${peso(q.amountMinor)}</span></div>
          <div class="sum-row"><span class="tile amber">${icon('i-dollar')}</span><div class="txn-main"><div class="txn-name">Transaction fee</div><div class="txn-meta">${q.rail === 'own' || q.rail === 'lux' ? 'Free' : q.rail === 'instapay' ? 'InstaPay' : 'PESONet'}</div></div><span class="amt ${q.feeMinor ? 'neg' : ''} num">${q.feeMinor ? '-' + peso(q.feeMinor) : peso(0)}</span></div>
          <div class="sum-row"><span class="tile violet">${icon('i-receive')}</span><div class="txn-main"><div class="txn-name">Total deducted</div><div class="txn-meta">From ${esc(q.source.nickname)}</div></div><span class="amt num">${peso(q.totalMinor)}</span></div>
        </div>
        ${f.sched ? `<div class="faint" style="font-size:11px;margin-top:10px;text-align:center">Fees and limits on the day apply. If your balance is short, that transfer is skipped and we notify you.</div>` : ''}
        <button class="btn btn-green btn-block btn-lg" style="margin-top:14px" id="confirmPay">${f.sched ? 'Schedule transfer' : 'Confirm payment'}</button>
      </div>`;
  },
  mount(ctx) {
    const f = F(), q = f.quote; if (!q) return;
    const tick = setInterval(() => {
      if (!$('#exp', ctx.el)) return clearInterval(tick);
      const left = Math.max(0, Math.round((q.expiresAt - Date.now()) / 1000));
      if (left <= 60) $('#exp', ctx.el).textContent = left ? `Review expires in ${left}s` : 'Review expired. Edit the amount to refresh it.';
      if (!left) { $('#confirmPay', ctx.el).disabled = true; clearInterval(tick); }
    }, 1000);
    ctx.onLeave(() => clearInterval(tick));
    const schedule = async () => {
      const sc = f.sched;
      try {
        const r = await authorize({ title: sc.frequency === 'once' ? 'Schedule transfer' : 'Set up repeating transfer', subtitle: `${peso(q.amountMinor)} to ${q.recipient.name} · enter your PIN`, processing: 'Saving your schedule' },
          auth => api.post('/api/transfers/schedule', { quoteId: q.quoteId, frequency: sc.frequency, startAt: at8(sc.start), endAt: sc.end ? at8(sc.end) + 16 * 3600e3 : null, purpose: f.purpose, note: f.note, ...auth }));
        if (!r) return;
        S.flow.send = null;
        toast(sc.frequency === 'once' ? 'Transfer scheduled' : 'Repeating transfer set up', 'pos');
        goRoot('/send/scheduled');
      } catch (e) {
        if (e.code === 'quote_expired' || e.code === 'quote_used') { toast(e.message, 'neg'); go('/send/amount', { replace: true }); return; }
        toast(e.message, 'neg');
      }
    };
    const submit = async (allowDuplicate = false) => {
      const body = { quoteId: q.quoteId, purpose: f.purpose, note: f.note, allowDuplicate };
      try {
        const tx = await authorize({ title: `Send ${peso(q.amountMinor)}`, subtitle: `to ${q.recipient.name} · enter your 6-digit PIN`, processing: 'Sending your money' },
          auth => api.post('/api/transfers', { ...body, ...auth }, { idem: f.key }));
        if (!tx) return;
        S.flow.send = null; S.cache.dash = null;
        showResult(tx, { title: 'Money sent', doneTo: '/home' });
      } catch (e) {
        if (e.code === 'possible_duplicate') {
          if (await dialog({ icon: 'i-alert', tone: 'red', title: 'Send again?', text: e.message, confirm: 'Send anyway', confirmCls: 'btn-green', cancel: 'Cancel' })) submit(true);
          return;
        }
        if (e.code === 'quote_expired' || e.code === 'quote_used') { toast(e.message, 'neg'); go('/send/amount', { replace: true }); return; }
        toast(e.message, 'neg');
      }
    };
    $('#confirmPay', ctx.el).onclick = () => (f.sched ? schedule() : submit());
  }
});

// ----- scheduled & repeating transfers -----------------------------------------------------------
/** Pause / Resume / Cancel buttons. A paused one-time schedule whose date has passed can only be
 *  cancelled (resuming it would always fail, audit L36). Shared with Bills → Scheduled payments. */
export function schedActions(x) {
  const stale = x.status !== 'active' && x.frequency === 'once' && x.nextRunAt < Date.now();
  return `${stale ? '<div class="faint" style="font-size:11px;margin-top:10px">The date of this paused payment has passed. Cancel it and schedule a new one if you still need it.</div>' : ''}<div class="row gap-8" style="margin-top:12px">${stale ? '' : `<button class="btn btn-dark btn-sm" data-act="${x.status === 'active' ? 'pause' : 'resume'}" data-id="${esc(x.id)}" style="flex:1">${x.status === 'active' ? 'Pause' : 'Resume'}</button>`}<button class="btn btn-danger btn-sm" data-act="cancel" data-id="${esc(x.id)}" style="flex:1">Cancel</button></div>`;
}
/** Busy state while the request runs: no double taps (audit L24). */
export function wireSchedActions(ctx, done, confirmCancel) {
  ctx.el.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    const a = b.dataset.act;
    if (a === 'cancel' && !await dialog(confirmCancel)) return;
    const btns = $$(`[data-id="${CSS.escape(b.dataset.id)}"]`, ctx.el), label = b.innerHTML;
    btns.forEach(x => { x.disabled = true; }); b.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>';
    try { await api.post(`/api/schedules/${encodeURIComponent(b.dataset.id)}/${a}`); toast(done[a], 'pos'); ctx.refresh(); }
    catch (err) { toast(err.message, 'neg'); if (b.isConnected) { btns.forEach(x => { x.disabled = false; }); b.innerHTML = label; } }
  });
}
route('/send/scheduled', {
  title: 'Scheduled transfers',
  async render() {
    const list = (await api.get('/api/schedules')).filter(x => x.kind === 'transfer');
    const card = x => { const t = x.transfer || {}; return `<div class="m-card" style="padding:14px">
        <div class="row gap-10"><span class="avatar ${avCls(t.recipient || '')}">${esc(initials(t.recipient || '?'))}</span><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${esc(x.title)}</div><div class="faint" style="font-size:11px">${esc(t.railName || '')}${t.accountMasked ? ' · ' + esc(t.accountMasked) : ''}</div></div><span class="tag ${x.status === 'active' ? 'tag-pos' : 'tag-warn'}">${x.status === 'active' ? 'Active' : 'Paused'}</span></div>
        <div class="row" style="margin-top:12px;gap:12px"><div style="flex:1"><div class="card-label">${x.status === 'active' ? 'Next transfer' : 'Next date when resumed'}</div><div class="num" style="font-size:15px;font-weight:500">${peso(x.amountMinor)} · ${esc(fmtDay(x.nextRunAt))}</div></div><div style="text-align:right"><div class="card-label">Repeats</div><div style="font-size:12px">${esc(FREQ[x.frequency])}</div></div></div>
        <div class="faint" style="font-size:11px;margin-top:6px">From ${esc(t.sourceName || 'your account')}${t.feeMinor ? ` · ${peso(t.feeMinor)} fee each` : ''}${x.endAt ? ` · ends ${esc(fmtDay(x.endAt))}` : x.frequency === 'once' ? '' : ' · no end date'}${t.purpose ? ' · ' + esc(t.purpose) : ''}</div>
        ${x.lastError ? `<div class="alert neg" style="margin-top:10px;padding:10px">${icon('i-alert')}<div>Last transfer was not sent: ${esc(x.lastError)}</div></div>` : x.lastTransactionId ? `<button class="chip" style="margin-top:10px;height:28px" data-go="/tx/${esc(x.lastTransactionId)}">${icon('i-receipt', 'ic ic-sm')}Last sent ${esc(fmtDay(x.lastRunAt))}</button>` : ''}
        ${schedActions(x)}</div>`; };
    return `${topbar('Scheduled transfers', { right: `<button class="ib" aria-label="New transfer" data-go="/send">${icon('i-plus')}</button>` })}
      ${list.length ? `<div class="list">${list.map(card).join('')}</div>`
        : emptyState({ il: 'ml-no-alerts', title: 'No scheduled transfers', text: 'Set up rent, allowances or savings once and we send them on time. Choose "When" on the amount screen.', action: '<button class="btn btn-lime btn-sm" data-go="/send">New transfer</button>' })}`;
  },
  mount(ctx) {
    wireSchedActions(ctx, { pause: 'Paused. Nothing is sent until you resume.', resume: 'Resumed', cancel: 'Scheduled transfer cancelled' },
      { title: 'Cancel this transfer?', text: 'Future transfers stop. Transfers already sent are not affected.', confirm: 'Cancel transfer', cancel: 'Keep' });
  }
});

// ----- saved recipients --------------------------------------------------------------------------
route('/recipients', {
  title: 'Saved recipients',
  async render() {
    const b = await api.get('/api/beneficiaries');
    return `${topbar('Saved recipients', { right: `<button class="ib" aria-label="Add recipient" data-go="/recipients/new">${icon('i-plus')}</button>` })}
      ${b.length ? `<div class="list">${b.map(x => `<div class="txn" style="cursor:default"><span class="avatar ${avCls(x.name)}">${esc(initials(x.nickname || x.name))}</span><div class="txn-main"><div class="txn-name">${esc(x.nickname || x.name)}</div><div class="txn-meta">${esc(x.bankName)}<i></i>${esc(x.accountMasked)}</div></div><div class="row gap-6"><button class="btn btn-dark btn-xs" data-send="${esc(x.id)}">Send</button><button class="ib ib-sm ib-plain" aria-label="Remove ${esc(x.nickname || x.name)}" data-del="${esc(x.id)}">${icon('i-x')}</button></div></div>`).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No saved recipients', text: 'Save people you send money to often.', action: '<button class="btn btn-lime btn-sm" data-go="/recipients/new">Add recipient</button>' })}`;
  },
  mount(ctx) {
    ctx.el.onclick = async e => {
      const s = e.target.closest('[data-send]'), d = e.target.closest('[data-del]');
      if (s) { const ben = (await api.get('/api/beneficiaries')).find(x => x.id === s.dataset.send); reset({ rail: ben.rail, beneficiaryId: ben.id, recipient: { name: ben.nickname || ben.name, sub: `${ben.bankName} · ${ben.accountMasked}` } }); go('/send/amount'); }
      if (d) { if (!await dialog({ title: 'Remove this recipient?', text: 'You can add them again anytime.', confirm: 'Remove' })) return; try { await api.del('/api/beneficiaries/' + d.dataset.del); toast('Recipient removed', 'pos'); ctx.refresh(); } catch (err) { toast(err.message, 'neg'); } }
    };
  }
});
route('/recipients/new', {
  title: 'Add recipient',
  async render() {
    const o = await opts();
    return `${topbar('Add recipient')}<div class="segmented lime" id="railSeg"><button class="is-active" data-r="lux">${esc(S.config.brandName)}</button><button data-r="instapay">InstaPay</button><button data-r="pesonet">PESONet</button></div>
      <form id="f" novalidate style="margin-top:14px"><div id="rf">${recipientForm('lux', o.banks)}</div>
      <label class="field" style="margin-top:12px"><span class="field-label">Nickname (optional)</span><input class="input" name="nickname" maxlength="30"></label>
      <div class="alert info" style="margin-top:12px">${icon('i-shield')}<div>We check the account name with the receiving bank before saving. Large transfers to new recipients may be reviewed for your protection.</div></div>
      <div id="verified" hidden style="margin-top:12px"></div>
      <button class="btn btn-green btn-lg btn-block" style="margin-top:14px" id="go">Verify recipient</button></form>`;
  },
  async mount(ctx) {
    const o = await opts(); let rail = 'lux', verified = null, busyNow = false;
    const btn = $('#go', ctx.el), box = $('#verified', ctx.el);
    // The verified account name is shown before saving; any change needs a new check (audit L16).
    const unverify = () => { verified = null; box.hidden = true; box.innerHTML = ''; btn.textContent = 'Verify recipient'; };
    const watch = () => $$('#rf input, #rf select', ctx.el).forEach(i => i.addEventListener('input', unverify));
    wireRecipientForm(ctx.el, unverify); watch();
    $('#railSeg', ctx.el).onclick = e => { const b = e.target.closest('button'); if (!b) return; rail = b.dataset.r; $$('#railSeg button', ctx.el).forEach(x => x.classList.toggle('is-active', x === b)); $('#rf', ctx.el).innerHTML = recipientForm(rail, o.banks); wireRecipientForm(ctx.el, unverify); watch(); unverify(); };
    $('#f', ctx.el).onsubmit = async e => {
      e.preventDefault(); if (busyNow) return; clearErrs(ctx.el);
      const body = readRecipient(ctx.el, rail); if (!body) return;
      busyNow = true; btn.disabled = true;
      try {
        if (!verified) {
          btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Verifying';
          verified = await api.post('/api/transfers/verify-recipient', body);
          box.innerHTML = verifiedHtml(verified); box.hidden = false;
          return;
        }
        btn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Saving';
        const saved = await authorize({ title: `Save ${verified.name}`, subtitle: 'Confirm with your 6-digit banking PIN', processing: 'Saving recipient' },
          auth => api.post('/api/beneficiaries', { ...body, nickname: $('[name=nickname]', ctx.el).value, ...auth }));
        if (!saved) return;
        toast('Recipient saved', 'pos'); go('/recipients', { replace: true });
      }
      catch (err) { const n = rail === 'lux' && body.mobile ? 'mobile' : rail === 'lux' || err.code !== 'bank' ? 'accountNumber' : 'bankCode'; ['recipient_not_found', 'invalid_account', 'own_account', 'invalid_mobile'].includes(err.code) ? fieldErr(ctx.el, n, err.message) : toast(err.message, 'neg'); }
      finally { busyNow = false; if (btn.isConnected) { btn.disabled = false; btn.textContent = verified ? 'Save recipient' : 'Verify recipient'; } }
    };
  }
});
