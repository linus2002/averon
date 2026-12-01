// QR banking (QR Ph): scan with camera, upload image, paste code, sandbox merchants, invalid QR
// handling, pay (amount, review, swipe to confirm + PIN), personal QR, payment requests, share.
import { route, api, S, go, topbar, toast, authorize, sheet } from '../app.js';
import { $, $$, icon, esc, peso, keypad, swipeHtml, makeSwipe, il, initials, copy, emptyState, meta } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';

const loadScript = (src, global) => window[global] ? Promise.resolve(window[global]) : new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = () => res(window[global]); s.onerror = () => rej(new Error('Could not load the QR library. Check your connection.')); document.head.appendChild(s);
});
// Self-hosted (public/vendor, pinned versions with SHA-256 in each file header): no third-party
// script origin is trusted by the security policy, so a CDN compromise cannot run code in the bank app.
const jsQR = () => loadScript('/vendor/jsQR.js', 'jsQR');
const qrGen = () => loadScript('/vendor/qrcode.js', 'qrcode');
async function qrSvg(payload) {
  const q = (await qrGen())(0, 'M'); q.addData(payload); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}
function decodeImageData(lib, data, w, h) { const r = lib(data, w, h, { inversionAttempts: 'attemptBoth' }); return r?.data || null; }

async function resolve(payload) {
  try { S.flow.qr = { payload, info: await api.post('/api/qr/resolve', { payload }), key: newKey('qr') }; go('/qr/pay'); }
  catch (e) { S.flow.qrError = e.message; go('/qr/invalid'); }
}

route('/qr/scan', {
  title: 'Scan to pay',
  render: () => `${topbar('Scan to pay', { right: `<button class="ib" aria-label="My QR code" data-go="/qr/me">${icon('i-receive')}</button>` })}
    <div class="scan-view" id="sv"><video id="vid" playsinline muted autoplay aria-label="Camera preview"></video><div class="frame"></div></div>
    <div class="faint" id="scanMsg" style="text-align:center;font-size:12px;margin-top:10px" aria-live="polite">Point your camera at a QR Ph code</div>
    <div class="grid grid-2" style="gap:8px;margin-top:12px">
      <label class="btn btn-dark" for="qrFile" style="cursor:pointer">${icon('i-download', 'ic ic-sm')}Upload image</label>
      <button class="btn btn-dark" id="paste">${icon('i-copy', 'ic ic-sm')}Paste code</button></div>
    <input type="file" id="qrFile" accept="image/*" class="sr-only">
    ${S.config.sandbox ? `<div class="m-sec"><h4>Sandbox merchants</h4></div><div class="list" id="merchants">${'<div class="sk" style="height:58px;border-radius:16px"></div>'.repeat(2)}</div>` : ''}`,
  async mount(ctx) {
    const video = $('#vid', ctx.el), msg = $('#scanMsg', ctx.el);
    let stream = null, done = false;
    const stop = () => { done = true; stream?.getTracks().forEach(t => t.stop()); };
    // go(), Back and pushState fire no hashchange: the router's leave hook stops the camera (audit H9).
    ctx.onLeave(stop);
    const found = p => { if (done) return; stop(); msg.textContent = 'Code found'; resolve(p); };
    $('#qrFile', ctx.el).onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const lib = await jsQR();
        const img = new Image(); img.src = URL.createObjectURL(file); await img.decode();
        const c = document.createElement('canvas'); const s = Math.min(1, 1200 / Math.max(img.width, img.height)); c.width = img.width * s; c.height = img.height * s;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
        const p = decodeImageData(lib, g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
        URL.revokeObjectURL(img.src);
        p ? found(p) : (S.flow.qrError = 'We could not find a QR code in that image. Try a sharper photo.', go('/qr/invalid'));
      } catch (err) { toast(err.message, 'neg'); }
    };
    $('#paste', ctx.el).onclick = () => {
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Paste a QR code</div><label class="field"><span class="field-label">QR Ph text</span><textarea class="input num" id="pq" placeholder="000201…" style="font-size:12px"></textarea></label><button class="btn btn-lime btn-block" style="margin-top:12px" id="pgo">Continue</button>`);
      $('#pq', s.el).focus();
      $('#pgo', s.el).onclick = () => { const v = $('#pq', s.el).value.trim(); if (!v) return toast('Paste a code first.', 'neg'); s.close(); found(v); };
    };
    if (S.config.sandbox) {
      try {
        const m = await api.get('/api/sandbox/merchants');
        $('#merchants', ctx.el).innerHTML = m.map((x, i) => `<button class="txn" data-m="${i}" style="width:100%;text-align:left;color:inherit"><span class="tile cyan">${icon('i-cart')}</span><div class="txn-main"><div class="txn-name">${esc(x.name)}</div><div class="txn-meta">${esc(x.city)}<i></i>${esc(x.category)}</div></div>${icon('i-scan', 'ic faint')}</button>`).join('');
        $('#merchants', ctx.el).onclick = e => { const b = e.target.closest('[data-m]'); if (b) found(m[+b.dataset.m].payload); };
      } catch {}
    }
    if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = 'Camera not available here. Upload or paste a code instead.'; return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (done || !video.isConnected) return stop();
      video.srcObject = stream; await video.play().catch(() => {});
      const lib = await jsQR();
      const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
      const loop = () => {
        if (done || !video.isConnected) return stop();
        if (video.readyState >= 2) {
          c.width = video.videoWidth; c.height = video.videoHeight; g.drawImage(video, 0, 0);
          const p = decodeImageData(lib, g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
          if (p) return found(p);
        }
        setTimeout(() => requestAnimationFrame(loop), 180);
      };
      loop();
    } catch (e) {
      msg.innerHTML = `<span style="color:var(--amber-500)">${e.name === 'NotAllowedError' ? 'Camera permission was denied.' : 'No camera found.'}</span> Upload or paste a code instead.`;
    }
  }
});

route('/qr/invalid', {
  cls: 'no-nav',
  render: () => `${topbar('Scan to pay')}<div class="empty" style="margin-top:30px">${il('ml-error')}<div class="empty-title">Can't use this QR code</div><p class="empty-text">${esc(S.flow.qrError || 'This QR code is not valid.')}</p><button class="btn btn-lime btn-sm" data-go="/qr/scan">Scan again</button></div>`
});

route('/qr/pay', {
  cls: 'no-nav dot-grid',
  async render() {
    const f = S.flow.qr; if (!f) { go('/qr/scan', { replace: true }); return ''; }
    const acc = (await api.get('/api/accounts')).filter(a => a.status === 'active' && a.type !== 'goal');
    f.accountId ||= acc[0]?.id; f.amount ??= f.info.fixedAmount ? (f.info.amountMinor / 100).toFixed(2) : '';
    const i = f.info, a = acc.find(x => x.id === f.accountId);
    return `${topbar(i.kind === 'merchant' ? 'Pay merchant' : 'Send money')}
      <div class="stack" style="align-items:center;margin-top:8px">
        ${i.kind === 'merchant' ? `<span class="tile cyan" style="width:84px;height:84px;border-radius:50%">${icon('i-cart', 'ic ic-xl')}</span>` : `<span class="avatar avatar-xl v">${esc(initials(i.name))}</span>`}
        <div class="faint" style="font-size:12px;margin-top:12px">${i.kind === 'merchant' ? `${esc(i.city)} · QR Ph merchant` : `${esc(S.config.brandName)} · ${esc(i.accountMasked)}`}</div>
        <div style="font-size:15px;font-weight:500">${esc(i.name)}</div>
        <div class="amount-input num" aria-live="polite"><span class="cur">₱</span><span id="amt">${f.amount ? Number(f.amount).toLocaleString('en-PH', { minimumFractionDigits: f.amount.includes('.') ? 2 : 0 }) : '0'}</span>${i.fixedAmount ? '' : '<span class="caret"></span>'}</div>
        ${i.fixedAmount ? '<span class="tag tag-info no-dot">Amount set by the QR code</span>' : ''}
      </div>
      ${i.fixedAmount ? '' : `<div class="keypad" id="pad" style="margin-top:6px"></div>`}
      <button class="setting" id="src" style="width:100%;margin-top:12px;text-align:left;color:inherit;cursor:pointer"><span class="tile blue">${icon('i-bank')}</span><div style="flex:1"><div class="t">From ${esc(a.nickname)}</div><div class="s num">${peso(a.availableMinor)} available · ${i.feeMinor ? `${peso(i.feeMinor)} fee` : 'no fee'}</div></div>${icon('i-chev-down', 'ic ic-sm faint')}</button>
      <div style="margin-top:14px;padding-bottom:20px">${swipeHtml('Slide to pay', 'swipe')}</div>`;
  },
  async mount(ctx) {
    const f = S.flow.qr; if (!f) return;
    const acc = (await api.get('/api/accounts')).filter(a => a.status === 'active' && a.type !== 'goal');
    const pad = $('#pad', ctx.el);
    if (pad) keypad(pad, k => {
      let a = f.amount || '';
      if (k === 'del') a = a.slice(0, -1); else if (k === '.') { if (!a.includes('.')) a = (a || '0') + '.'; }
      else { if (a.includes('.') && a.split('.')[1].length >= 2) return; if (a.length >= 9) return; a = a === '0' ? k : a + k; }
      f.amount = a; $('#amt', ctx.el).textContent = a ? (a.includes('.') ? Number(a.split('.')[0]).toLocaleString('en-PH') + '.' + a.split('.')[1] : Number(a).toLocaleString('en-PH')) : '0';
    }, { bio: false, dot: true });
    $('#src', ctx.el).onclick = () => {
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Pay from</div><div class="list">${acc.map(a => `<button class="setting" data-a="${esc(a.id)}" style="text-align:left;color:inherit;cursor:pointer"><span class="tile blue">${icon('i-bank')}</span><div style="flex:1"><div class="t">${esc(a.nickname)}</div><div class="s num">${peso(a.availableMinor)} available</div></div>${a.id === f.accountId ? icon('i-check', 'ic ic-sm') : ''}</button>`).join('')}</div>`);
      s.el.onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return; f.accountId = b.dataset.a; s.close(); ctx.refresh(); };
    };
    makeSwipe($('#swipe', ctx.el), async resetSwipe => {
      const minor = Math.round(Number(f.amount || 0) * 100);
      if (minor < 100) { toast('Enter an amount of at least ₱1.00.', 'neg'); return resetSwipe(); }
      const a = acc.find(x => x.id === f.accountId);
      const fee = f.info.feeMinor || 0;
      if (minor + fee > a.availableMinor) { toast(`Not enough balance${fee ? ` including the ${peso(fee)} fee` : ''}. Available ${peso(a.availableMinor)}.`, 'neg'); return resetSwipe(); }
      try {
        const tx = await authorize({ title: `Pay ${peso(minor)}`, subtitle: `to ${f.info.name}${f.info.feeMinor ? ` · ${peso(f.info.feeMinor)} fee` : ''}`, processing: 'Paying' },
          auth => api.post('/api/qr/pay', { accountId: f.accountId, payload: f.payload, amount: (minor / 100).toFixed(2), ...auth }, { idem: f.key }));
        if (!tx) return resetSwipe();
        S.flow.qr = null; S.cache.dash = null;
        showResult(tx, { title: 'Payment sent', doneTo: '/home' });
      } catch (e) { toast(e.message, 'neg'); resetSwipe(); }
    });
  }
});

const REQ = { open: ['tag-warn', 'Waiting'], paid: ['tag-pos', 'Paid'], cancelled: ['tag-neg', 'Cancelled'], expired: ['tag-neu', 'Expired'] };
route('/qr/me', {
  title: 'Receive money',
  async render() {
    const [mine, reqs] = await Promise.all([api.get('/api/qr/me'), api.get('/api/qr/requests')]);
    // A request QR is one-time: once it is paid, expired or cancelled, show the plain QR again.
    if (S.flow.qrReq && reqs.find(r => r.id === S.flow.qrReq.requestId)?.status !== 'open') S.flow.qrReq = null;
    const q = S.flow.qrReq || mine;
    S.flow.qrMine = q;
    return `${topbar('Receive money', { right: `<button class="ib" aria-label="Scan to pay" data-go="/qr/scan">${icon('i-scan')}</button>` })}
      <div class="m-card" style="text-align:center;padding:22px 16px">
        <div class="qr-box" id="qr" role="img" aria-label="Your QR Ph code"><span class="spinner" style="color:var(--ink)"></span></div>
        <div style="font-size:15px;font-weight:500;margin-top:14px">${esc(q.name)}</div>
        <div class="faint num" style="font-size:12px">${esc(S.config.brandName)} · ${esc(q.accountMasked)}</div>
        ${q.amountMinor ? `<div class="num" style="font-size:28px;font-weight:500;margin-top:8px">${peso(q.amountMinor)}</div><span class="tag tag-warn">Payment request</span>` : '<div class="faint" style="font-size:11px;margin-top:6px">Works with any QR Ph enabled bank or e-wallet app</div>'}
      </div>
      <div class="actions" style="margin-top:8px">
        <button class="action" id="share"><span class="ab">${icon('i-send')}</span>Share</button>
        <button class="action" id="copyQ"><span class="ab">${icon('i-copy')}</span>Copy</button>
        <button class="action" id="${q.amountMinor ? 'clear' : 'req'}"><span class="ab">${icon(q.amountMinor ? 'i-x' : 'i-plus')}</span>${q.amountMinor ? 'Clear amount' : 'Set amount'}</button>
      </div>
      <div class="m-sec"><h4>Payment requests</h4></div>
      ${reqs.length ? `<div class="list">${reqs.map(r => { const st = REQ[r.status] || REQ.open; return `<div class="txn" style="cursor:default"><span class="tile lime">${icon('i-receive')}</span><div class="txn-main"><div class="txn-name">${r.note ? esc(r.note) : 'Payment request'}</div><div class="txn-meta">${meta(r.createdAt)}</div></div><div class="txn-end"><div class="amt num">${r.amountMinor ? peso(r.amountMinor) : 'Any amount'}</div><div class="txn-meta"><span class="tag ${st[0]} no-dot" style="height:18px;padding:0 6px;font-size:10px">${st[1]}</span></div></div></div>`; }).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No requests yet', text: 'Set an amount to create a one-time payment request.' })}`;
  },
  async mount(ctx) {
    const q = S.flow.qrMine;
    try { $('#qr', ctx.el).innerHTML = await qrSvg(q.payload); } catch (e) { $('#qr', ctx.el).innerHTML = `<span style="color:var(--ink);font-size:12px">${esc(e.message)}</span>`; }
    $('#share', ctx.el).onclick = async () => {
      const text = `Pay ${q.name} via QR Ph${q.amountMinor ? ` (${peso(q.amountMinor)})` : ''}: ${q.payload}`;
      try { if (navigator.share) return await navigator.share({ title: 'My QR Ph code', text }); } catch (e) { if (e.name === 'AbortError') return; }
      copy(text, 'QR code copied to share');
    };
    $('#copyQ', ctx.el).onclick = () => copy(q.payload, 'QR code copied');
    const c = $('#clear', ctx.el); if (c) c.onclick = () => { S.flow.qrReq = null; ctx.refresh(); };
    const r = $('#req', ctx.el);
    if (r) r.onclick = () => {
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Request an amount</div>
        <label class="field"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-dollar')}<input class="input has-suffix num" id="ra" inputmode="decimal" placeholder="0.00"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div></label>
        <label class="field" style="margin-top:10px"><span class="field-label">What's it for? (optional)</span><input class="input" id="rn" maxlength="60" placeholder="e.g. Dinner split"></label>
        <button class="btn btn-lime btn-block" style="margin-top:14px" id="rgo">Create QR code</button>`);
      $('#ra', s.el).focus();
      $('#rgo', s.el).onclick = async () => {
        const v = $('#ra', s.el).value.replace(/,/g, '');
        if (!/^\d{1,9}(\.\d{1,2})?$/.test(v) || +v < 1) return toast('Enter an amount of at least ₱1.00.', 'neg');
        try { S.flow.qrReq = await api.post('/api/qr/request', { amount: (+v).toFixed(2), note: $('#rn', s.el).value }); s.close(); ctx.refresh(); } catch (e) { toast(e.message, 'neg'); }
      };
    };
  }
});
void $$;
