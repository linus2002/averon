// Authentication and onboarding: splash, welcome, login (+ new-device OTP), PIN / biometric
// unlock (kit reference screen 9), forgot password, account recovery, registration and the
// KYC onboarding flow (contact OTP, personal, address, employment, ID, selfie & liveness,
// PIN, biometrics, review, pending / approved / rejected).
import { route, api, S, go, back, topbar, toast, signedIn, loadMe, remembered, bioKey, deviceId, deviceName, biometricPrompt, dialog, takeReturn, tokens } from '../app.js';
import { $, $$, icon, esc, il, keypad } from '../kit.js';
import { isNative, normalizeServer, serverAddress, savedServer, saveServer, defaultServer, testServer } from '../server.js';

const dev = () => ({ deviceId: deviceId(), deviceName: deviceName() });
const brand = () => esc(S.config.brandName);
const fieldErr = (el, name, msg) => {
  const f = $(`[name="${name}"]`, el)?.closest('.field');
  if (!f) return toast(msg, 'neg');
  f.classList.add('is-error');
  let h = $('.field-help', f); if (!h) { h = document.createElement('span'); h.className = 'field-help'; f.appendChild(h); }
  h.dataset.orig ??= h.textContent; h.textContent = msg;
  $(`[name="${name}"]`, el).focus();
};
const clearErrs = el => $$('.field.is-error', el).forEach(f => { f.classList.remove('is-error'); const h = $('.field-help', f); if (h && h.dataset.orig !== undefined) h.textContent = h.dataset.orig; });
const formData = form => Object.fromEntries(new FormData(form).entries());
/** Submit button busy state using kit spinner. */
async function busy(btn, fn) {
  const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner" style="width:16px;height:16px"></span>${esc(btn.dataset.busy || 'Please wait')}`;
  try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; } }
}
const ERR_FIELD = { invalid_mobile: 'mobile', invalid_email: 'email', weak_password: 'password', terms_required: 'acceptTerms', invalid_credentials: 'password', already_registered: 'mobile',
  name_required: 'firstName', name_invalid: 'firstName', birthdate_invalid: 'birthDate', underage: 'birthDate', address_required: 'addressLine', postal_invalid: 'postalCode',
  employment_invalid: 'employmentStatus', income_invalid: 'incomeBand', sof_required: 'sourceOfFunds', occupation_required: 'occupation', id_type: 'idType', id_number: 'idNumber', id_image: 'idImage',
  recovery_mismatch: 'birthDate', reset_expired: 'password' };
const showErr = (el, e) => ERR_FIELD[e.code] ? fieldErr(el, ERR_FIELD[e.code], e.message) : toast(e.message, 'neg');
const brandMark = (size = 56) => `<span class="brand-mark" style="width:${size}px;height:${size}px">${icon('i-logo', 'ic ic-lg')}</span>`;
const pwField = (name, label, ph, help = '', auto = 'current-password') => `<label class="field"><span class="field-label">${label}</span><div class="input-wrap">${icon('i-lock')}<input class="input has-suffix" type="password" name="${name}" placeholder="${ph}" autocomplete="${auto}" required><span class="suffix"><button type="button" class="ib ib-sm ib-plain" data-peek aria-label="Show password">${icon('i-eye')}</button></span></div>${help ? `<span class="field-help">${help}</span>` : ''}</label>`;
document.addEventListener('click', e => {
  const b = e.target.closest('[data-peek]'); if (!b) return;
  const i = b.closest('.input-wrap').querySelector('input'); const show = i.type === 'password';
  i.type = show ? 'text' : 'password'; b.innerHTML = icon(show ? 'i-eye-off' : 'i-eye'); b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});
const sandboxHint = otp => otp?.sandboxCode ? `<div class="alert info" style="margin-top:12px">${icon('i-info')}<div><div class="alert-title">Sandbox code</div>No SMS or email gateway is connected. Your code is <b class="num" style="font-weight:500;color:var(--text)">${esc(otp.sandboxCode)}</b>.</div></div>` : '';

// ----- OTP widget (kit .otp) -------------------------------------------------------------------
const otpHtml = () => `<div class="otp" id="otp" style="justify-content:center">${[1, 2, 3, 4, 5, 6].map(i => `<input inputmode="numeric" autocomplete="${i === 1 ? 'one-time-code' : 'off'}" aria-label="Digit ${i}">`).join('')}</div>`;
function wireOtp(el, onDone) {
  const ins = $$('#otp input', el);
  const val = () => ins.map(x => x.value).join('');
  let busy = false;
  const check = () => { if (!busy && val().length === 6) { busy = true; Promise.resolve(onDone(val(), () => { ins.forEach(x => { x.value = ''; }); ins[0].focus(); })).finally(() => { busy = false; }); } };
  // Digits are placed on keydown so fast typing never depends on focus moving first.
  const fill = (from, digits) => { [...digits].slice(0, 6 - from).forEach((c, k) => { ins[from + k].value = c; }); ins[Math.min(5, from + digits.length)].focus(); check(); };
  ins.forEach((inp, i) => {
    inp.addEventListener('keydown', e => {
      if (/^\d$/.test(e.key)) { e.preventDefault(); fill(i, e.key); return; }
      if (e.key === 'Backspace') { e.preventDefault(); if (inp.value) inp.value = ''; else if (ins[i - 1]) { ins[i - 1].value = ''; ins[i - 1].focus(); } }
      if (e.key === 'ArrowLeft' && ins[i - 1]) ins[i - 1].focus();
      if (e.key === 'ArrowRight' && ins[i + 1]) ins[i + 1].focus();
    });
    inp.addEventListener('paste', e => { e.preventDefault(); fill(i, (e.clipboardData.getData('text') || '').replace(/\D/g, '')); });
    // mobile keyboards / SMS autofill fire input events instead of keydown
    inp.addEventListener('input', () => { const v = inp.value.replace(/\D/g, ''); inp.value = ''; if (v) fill(i, v); });
  });
  ins[0].focus();
}
function resendTimer(ctx, btn, ms = 30000) {
  let left = Math.max(0, Math.ceil(ms / 1000));
  btn.disabled = true;
  const tick = () => { if (!btn.isConnected) return clearInterval(t); btn.textContent = left > 0 ? `Resend in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Resend code'; btn.disabled = left > 0; left--; if (left < -1) clearInterval(t); };
  const t = setInterval(tick, 1000); tick();
  ctx.onLeave?.(() => clearInterval(t));
}

// ----- after sign-in routing ----------------------------------------------------------------
async function afterSignIn(t) {
  signedIn(t);
  await loadMe();
  // Back to the screen the customer was on before the lock / sign-out (audit L1).
  if (S.me.status === 'active') { go(takeReturn(S.me.id) || '/home', { replace: true }); toast(`Welcome back, ${S.me.firstName || ''}`.trim(), 'pos'); }
  else go('/onboarding', { replace: true });
}

// ----- server address (Android app only) ---------------------------------------------------------
// On the web the app always talks to the server that served it, so none of this shows there.
const serverLink = () => isNative()
  ? `<div style="text-align:center;margin-top:12px"><button type="button" class="btn btn-ghost btn-xs" data-go="/server" style="padding:0 4px">${icon('i-globe', 'ic ic-sm')}Server settings</button></div>`
  : '';
route('/server', {
  auth: 'public', cls: 'no-nav',
  render: ctx => {
    const first = ctx.query.first === '1';
    return `${first ? `<div class="stack" style="align-items:center;text-align:center;margin-top:24px">${brandMark(56)}<div style="font-size:19px;font-weight:500;margin-top:16px">Connect to your server</div><div class="faint" style="font-size:12px;margin-top:4px;max-width:280px">This test app talks to an ${brand()} server. Check the address, test it, then continue.</div></div>` : topbar('Server')}
    <form id="f" class="stack gap-12" style="margin-top:18px" novalidate>
      <label class="field"><span class="field-label">Server address</span><div class="input-wrap">${icon('i-globe')}<input class="input" name="server" type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="http://192.168.1.10:4300" value="${esc(serverAddress())}"></div>
        <span class="field-help">The computer running ${brand()} (npm run dev) or a hosted server. With a PC address this phone must be on the same Wi-Fi.</span></label>
      <div id="srvResult" role="status" aria-live="polite"></div>
      <button type="button" class="btn btn-dark btn-lg btn-block" id="srvTest" data-busy="Testing">${icon('i-refresh', 'ic ic-sm')}Test connection</button>
      <button class="btn btn-lime btn-lg btn-block" data-busy="Checking">${first ? 'Save and continue' : 'Save'}</button>
      ${defaultServer() ? `<div style="text-align:center"><button type="button" class="btn btn-ghost btn-xs" id="srvDefault" style="padding:0 4px">Use the default (${esc(defaultServer())})</button></div>` : ''}
    </form>
    <div class="alert info" style="margin-top:14px">${icon('i-info')}<div>Sandbox test build: no real money moves. Changing the server signs you out on this phone.</div></div>`;
  },
  mount(ctx) {
    const first = ctx.query.first === '1';
    const input = $('[name="server"]', ctx.el), out = $('#srvResult', ctx.el);
    const show = (ok, title, text) => { out.innerHTML = `<div class="alert ${ok ? 'pos' : 'neg'}">${icon(ok ? 'i-check-circle' : 'i-alert')}<div><div class="alert-title">${esc(title)}</div>${esc(text)}</div></div>`; };
    const read = () => {
      clearErrs(ctx.el); out.innerHTML = '';
      const url = normalizeServer(input.value);
      if (!url) fieldErr(ctx.el, 'server', 'Enter an address like http://192.168.1.10:4300.');
      else input.value = url;
      return url;
    };
    const check = async url => {
      try { const c = await testServer(url); show(true, 'Connected', `${c.brandName}${c.version ? ' · version ' + c.version : ''}${c.sandbox ? ' · sandbox' : ''}`); return true; }
      catch (e) { show(false, 'Could not connect', e.message); return false; }
    };
    $('#srvTest', ctx.el).onclick = e => { const url = read(); if (url) busy(e.currentTarget, () => check(url)); };
    const def = $('#srvDefault', ctx.el);
    if (def) def.onclick = () => { input.value = defaultServer(); clearErrs(ctx.el); out.innerHTML = ''; };
    $('#f', ctx.el).onsubmit = e => {
      e.preventDefault();
      const url = read(); if (!url) return;
      busy($('button.btn-lime', e.target), async () => {
        if (!await check(url) && !await dialog({ icon: 'i-alert', tone: 'red', title: 'Save anyway?', text: 'The app could not reach this server. You can still save it and try again later.', confirm: 'Save anyway', confirmCls: 'btn-lime', cancel: 'Edit address' })) return;
        const changed = url !== savedServer();
        const switched = changed && savedServer() !== null || (!savedServer() && url !== defaultServer());
        saveServer(url);
        // Sessions and the remembered user belong to the old server.
        if (switched) { tokens.clear(); remembered.clear(); }
        if (!first && !changed) { toast('Server saved', 'pos'); return back('/welcome'); }
        // Start again so the app loads its settings (brand, sandbox, timeouts) from the new server.
        history.replaceState(null, '', '#/splash');
        location.reload();
      });
    };
  }
});

// ----- splash & welcome ---------------------------------------------------------------------------
route('/splash', {
  auth: 'public', cls: 'no-nav',
  render: () => `<div class="full-center">${brandMark(72)}<div style="font-size:19px;font-weight:500;margin-top:18px">${brand()}</div><div class="faint" style="font-size:12px;margin-top:4px">Secure mobile banking</div><span class="spinner" style="color:var(--lime-400);margin-top:28px"></span></div>`,
  mount: () => setTimeout(() => { if (location.hash === '#/splash') go(remembered.get() ? '/unlock' : '/welcome', { replace: true }); }, 900)
});
// Onboarding carousel. Art lives in public/img/onboarding/*.svg (LUX palette, kit illustration
// style); it is inlined so it renders with Poppins. The highlighted phrase uses the kit's lime
// gradient text treatment.
const SLIDES = [
  { art: 'pay', title: 'Money moves', hi: "shouldn't be stressful", sub: 'Send money over InstaPay and PESONet in seconds, right from your phone.' },
  { art: 'freedom', title: 'Your freedom', hi: 'starts with Averon', sub: 'Pay bills, send money and check your balance. No queues, no paperwork.' },
  { art: 'card', title: 'Get your', hi: 'Averon debit card', sub: 'A virtual card the moment you sign up. Freeze it, set limits and pay anywhere.' },
  { art: 'savings', title: 'Savings that grow', hi: 'at 3.25% a year', sub: 'Set goals, turn on auto-save and watch the interest add up.' }
];
const artCache = {};
const loadArt = name => (artCache[name] ||= fetch(`/img/onboarding/${name}.svg`).then(r => (r.ok ? r.text() : '')).catch(() => ''));
const limeText = 'background:var(--grad-lime);-webkit-background-clip:text;background-clip:text;color:transparent;font-weight:500';
route('/welcome', {
  auth: 'public', cls: 'no-nav',
  async render() {
    const arts = await Promise.all(SLIDES.map(s => loadArt(s.art)));
    return `<div class="stack" style="min-height:100%">
      <div class="row gap-10"><span class="brand-mark">${icon('i-logo')}</span><span style="font-size:15px;font-weight:500">${brand()}</span>
        <button class="btn btn-ghost btn-xs ml-auto" id="obSkip" style="padding:0 4px">Skip</button></div>
      <div class="hscroll" id="obSlides" style="scroll-snap-type:x mandatory;gap:16px;margin-top:6px" aria-roledescription="carousel" aria-label="Welcome to ${brand()}">
        ${SLIDES.map((s, i) => `<section class="stack" style="flex:0 0 100%;scroll-snap-align:center;align-items:center;text-align:center" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${esc(SLIDES.length)}">
          <div style="width:100%;max-width:300px;aspect-ratio:320/280">${arts[i].replace('<svg ', '<svg style="width:100%;height:100%;display:block" ')}</div>
          <div style="font-size:26px;font-weight:400;letter-spacing:-.02em;line-height:1.18;margin-top:8px">${esc(s.title)}<br><span style="${limeText}">${esc(s.hi)}</span></div>
          <div class="faint" style="font-size:13px;margin-top:10px;max-width:270px">${esc(s.sub)}</div>
        </section>`).join('')}
      </div>
      <div class="row gap-6" id="obDots" style="width:96px;margin:18px auto 0">${SLIDES.map((_, i) => `<button aria-label="Show slide ${i + 1}" data-i="${i}" style="flex:1;height:4px;border:0;padding:0;border-radius:4px;cursor:pointer;background:var(${i ? '--s4' : '--lime-400'})"></button>`).join('')}</div>
      <div class="stack gap-8" style="width:100%;margin-top:auto;padding-top:22px;text-align:center">
        <button class="btn btn-lime btn-lg btn-block" data-go="/register">Open an account</button>
        <button class="btn btn-dark btn-lg btn-block" data-go="/login">Sign in</button>
        ${S.config.sandbox ? `<div class="faint" style="font-size:11px;margin-top:6px">Sandbox environment · no real money moves</div>` : ''}
        ${serverLink()}
      </div></div>`;
  },
  mount(ctx) {
    const track = $('#obSlides', ctx.el), dots = $$('#obDots button', ctx.el);
    const step = () => track.clientWidth - 32 + 16;   // slide width (track minus .hscroll padding) + gap
    let idx = 0, timer = null;
    const paint = i => { idx = i; dots.forEach((d, k) => { d.style.background = `var(${k === i ? '--lime-400' : '--s4'})`; d.setAttribute('aria-current', k === i ? 'true' : 'false'); }); $('#obSkip', ctx.el).hidden = i === SLIDES.length - 1; };
    const show = i => track.scrollTo({ left: i * step(), behavior: 'smooth' });
    track.addEventListener('scroll', () => paint(Math.max(0, Math.min(SLIDES.length - 1, Math.round(track.scrollLeft / step())))), { passive: true });
    dots.forEach(d => d.onclick = () => { stop(); show(+d.dataset.i); });
    $('#obSkip', ctx.el).onclick = () => { stop(); show(SLIDES.length - 1); };
    const stop = () => { clearInterval(timer); timer = null; };
    ['pointerdown', 'touchstart', 'wheel', 'keydown'].forEach(ev => track.addEventListener(ev, stop, { passive: true }));
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) timer = setInterval(() => { if (!track.isConnected) return stop(); show((idx + 1) % SLIDES.length); }, 5000);
    paint(0);
  }
});

// ----- login --------------------------------------------------------------------------------
route('/login', {
  auth: 'public', cls: 'no-nav',
  render: () => `${topbar('Sign in')}
    <div style="font-size:19px;font-weight:500;margin-top:6px">Welcome back</div><div class="faint" style="font-size:12px;margin-top:4px">Sign in with your mobile number or email.</div>
    <form id="f" class="stack gap-12" style="margin-top:18px" novalidate>
      <label class="field"><span class="field-label">Mobile number or email</span><div class="input-wrap">${icon('i-user')}<input class="input" name="identifier" autocomplete="username" placeholder="09XX XXX XXXX" required autofocus></div></label>
      ${pwField('password', 'Password', 'Your password')}
      <div class="row"><button type="button" class="btn btn-ghost btn-xs" id="toForgot" style="padding:0">Forgot password?</button><button type="button" class="btn btn-ghost btn-xs ml-auto" id="toRecover" style="padding:0">Recover account</button></div>
      <button class="btn btn-lime btn-lg btn-block" data-busy="Signing in">Sign in</button>
    </form>
    ${S.config.sandbox ? `<div class="alert info" style="margin-top:14px">${icon('i-info')}<div><div class="alert-title">Sandbox demo account</div>09171234567 · Sandbox1234 · PIN 147258</div></div>` : ''}
    <div class="faint" style="font-size:12px;text-align:center;margin-top:18px">New to ${brand()}? <a href="#/register">Open an account</a></div>
    ${serverLink()}`,
  mount(ctx) {
    // Entering Forgot password / Recover account from here always starts a fresh attempt (audit M6).
    $('#toForgot', ctx.el).onclick = () => { S.flow.reset = null; go('/forgot'); };
    $('#toRecover', ctx.el).onclick = () => { S.flow.recover = null; go('/recover'); };
    $('#f', ctx.el).onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      const d = formData(e.target);
      if (!d.identifier.trim()) return fieldErr(ctx.el, 'identifier', 'Enter your mobile number or email.');
      if (!d.password) return fieldErr(ctx.el, 'password', 'Enter your password.');
      busy($('button.btn-lime', e.target), async () => {
        try {
          const r = await api.post('/api/auth/login', { ...d, ...dev() }, { auth: false });
          if (r.otpRequired) { S.flow.login = r; go('/login/otp'); } else await afterSignIn(r);
        } catch (err) { err.code === 'account_locked' ? fieldErr(ctx.el, 'password', err.message) : showErr(ctx.el, err); }
      });
    };
  }
});
route('/login/otp', {
  auth: 'public', cls: 'no-nav',
  render() {
    const f = S.flow.login; if (!f) { go('/login', { replace: true }); return ''; }
    return `${topbar('New device')}
      <div class="stack" style="align-items:center;text-align:center;margin-top:10px"><span class="tile soft-green green" style="width:56px;height:56px;border-radius:50%">${icon('i-phone', 'ic ic-lg')}</span>
      <div style="font-size:19px;font-weight:500;margin-top:14px">Verify it's you</div><div class="faint" style="font-size:12px;margin-top:4px;max-width:260px">This device is new. Enter the 6-digit code we sent to ${esc(f.destinationMasked)}.</div></div>
      <div style="margin-top:22px">${otpHtml()}</div><div class="field-help" id="otpMsg" style="text-align:center;margin-top:10px" aria-live="assertive"></div>
      <div class="row" style="justify-content:center;margin-top:6px"><button class="btn btn-ghost btn-xs" id="resend">Resend code</button></div>${sandboxHint(f)}`;
  },
  mount(ctx) {
    const f = S.flow.login; if (!f) return;
    resendTimer(ctx, $('#resend', ctx.el));
    $('#resend', ctx.el).onclick = () => { toast('For a new code, sign in again.'); go('/login', { replace: true }); };
    wireOtp(ctx.el, async (code, reset) => {
      try { const t = await api.post('/api/auth/login/verify-device', { challengeId: f.challengeId, code, ...dev() }, { auth: false }); S.flow.login = null; await afterSignIn(t); }
      catch (e) { $('#otpMsg', ctx.el).textContent = e.message; $('#otpMsg', ctx.el).style.color = 'var(--red-400)'; reset(); }
    });
  }
});

// ----- PIN unlock (kit passcode screen) ---------------------------------------------------------
route('/unlock', {
  auth: 'public', cls: 'no-nav',
  render() {
    const u = remembered.get(); if (!u) { go('/login', { replace: true }); return ''; }
    return `<div class="stack" style="align-items:center;text-align:center;margin-top:30px">
        ${brandMark()}
        <div style="font-size:19px;font-weight:500;margin-top:18px">Welcome back${u.firstName ? ', ' + esc(u.firstName) : ''}</div>
        <div class="faint" style="font-size:12px;margin-top:4px">Enter your 6 digit passcode</div>
        <div class="pin-dots" id="pinDots" style="margin-top:28px"><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <div class="field-help" id="pinMsg" style="min-height:16px;margin-top:10px" aria-live="assertive"></div>
        <button class="btn btn-ghost btn-xs" style="margin-top:6px" id="forgotPin">Forgot passcode?</button>
      </div>
      <div class="keypad" id="pinPad" style="position:absolute;left:22px;right:22px;bottom:40px"></div>`;
  },
  async mount(ctx) {
    const u = remembered.get(); if (!u) return;
    const hasBio = await bioKey.has(u.id);
    // submitting: from the 6th digit (or a biometric attempt) until the reply; taps are ignored so a
    // PIN is never sent twice and counted twice toward the lockout (audit H1).
    let pin = '', locked = false, submitting = false;
    const dots = $$('#pinDots i', ctx.el), msg = $('#pinMsg', ctx.el);
    const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
    const fail = e => {
      $('#pinDots', ctx.el).classList.add('shake'); setTimeout(() => $('#pinDots', ctx.el)?.classList.remove('shake'), 400);
      msg.textContent = e.message; msg.style.color = 'var(--red-400)'; pin = ''; paint();
      if (e.code === 'device_not_trusted') { remembered.clear(); setTimeout(() => go('/login', { replace: true }), 900); }
      if (['pin_locked', 'account_locked', 'account_suspended', 'account_closed', 'unlock_paused'].includes(e.code)) locked = true;
    };
    const bio = async () => {
      if (!hasBio) return toast('Biometric unlock is off. Turn it on in Security.');
      if (submitting) return;
      submitting = true;
      try {
        const { challenge } = await api.post('/api/auth/biometric/challenge', { userId: u.id, ...dev() }, { auth: false });
        if (!await scanSheet()) return;
        const t = await api.post('/api/auth/biometric/unlock', { userId: u.id, challenge, signature: await bioKey.sign(u.id, challenge), ...dev() }, { auth: false });
        await afterSignIn(t);
      } catch (e) { fail(e); }
      finally { submitting = false; }
    };
    keypad($('#pinPad', ctx.el), async k => {
      if (locked || submitting) return;
      if (k === 'del') pin = pin.slice(0, -1);
      else if (k === 'bio') return bio();
      else if (pin.length < 6) pin += k;
      paint();
      if (pin.length === 6) {
        const entered = pin; submitting = true;
        try { const t = await api.post('/api/auth/unlock', { userId: u.id, pin: entered, ...dev() }, { auth: false }); await afterSignIn(t); }
        catch (e) { await new Promise(r => setTimeout(r, 150)); fail(e); }
        finally { submitting = false; }
      }
    }, { bio: hasBio });
    $('#forgotPin', ctx.el).onclick = async () => {
      if (await dialog({ icon: 'i-lock', tone: 'lime', title: 'Use your password instead?', text: 'Sign in with your password. You can change your PIN in Security after signing in.', confirm: 'Sign in with password', confirmCls: 'btn-lime', cancel: 'Cancel' })) go('/login');
    };
    if (hasBio) setTimeout(bio, 350);
  }
});
async function scanSheet() {
  const { sheet } = await import('../app.js');
  const s = sheet('<div style="min-height:230px"></div>');
  const ok = await biometricPrompt();
  s.close();
  return ok;
}

// ----- forgot password & account recovery -----------------------------------------------------------
const startAgain = (label = 'Use a different number or start again') => `<div class="row" style="justify-content:center;margin-top:14px"><button type="button" class="btn btn-ghost btn-xs" id="startAgain">${esc(label)}</button></div>`;
const newPasswordForm = (title, sub) => `${topbar(title)}
  <div style="font-size:19px;font-weight:500;margin-top:6px">${esc(title)}</div><div class="faint" style="font-size:12px;margin-top:4px">${esc(sub)}</div>
  <form id="pw" class="stack gap-12" style="margin-top:18px" novalidate>
    ${pwField('password', 'New password', 'At least 10 characters', 'Use letters and numbers, at least 10 characters.', 'new-password')}
    ${pwField('confirm', 'Confirm new password', 'Type it again', '', 'new-password')}
    <button class="btn btn-lime btn-lg btn-block" data-busy="Saving">Save new password</button></form>`;
/** flow: 'reset' (forgot password) or 'recover'. The flow state is dropped once used or expired. */
function wireNewPassword(ctx, resetToken, flow) {
  $('#pw', ctx.el).onsubmit = e => {
    e.preventDefault(); clearErrs(ctx.el);
    const d = formData(e.target);
    if (d.password.length < 10 || !/[a-z]/i.test(d.password) || !/\d/.test(d.password)) return fieldErr(ctx.el, 'password', 'Use at least 10 characters with letters and numbers.');
    if (d.password !== d.confirm) return fieldErr(ctx.el, 'confirm', 'Passwords do not match.');
    busy($('button.btn-lime', e.target), async () => {
      try { await api.post('/api/auth/reset', { resetToken, password: d.password }, { auth: false }); S.flow.reset = null; S.flow.recover = null; toast('Password changed. Sign in with your new password.', 'pos'); go('/login', { replace: true }); }
      catch (err) { showErr(ctx.el, err); if (err.code === 'reset_expired') { S.flow[flow] = null; setTimeout(() => go(flow === 'recover' ? '/recover' : '/forgot', { replace: true }), 1200); } }
    });
  };
}
/** A code step whose code has expired starts over instead of asking for a dead code (audit M6). */
const expired = st => st?.otp?.expiresAt && st.otp.expiresAt < Date.now();
function wireStartAgain(ctx, flow) {
  const b = $('#startAgain', ctx.el);
  if (b) b.onclick = () => { S.flow[flow] = null; ctx.refresh(); };
}
route('/forgot', {
  auth: 'public', cls: 'no-nav',
  render() {
    if (expired(S.flow.reset)) { S.flow.reset = null; toast('That code expired. Request a new one.'); }
    const st = S.flow.reset;
    if (st?.token) return newPasswordForm('Create a new password', 'This signs you out on all other devices.') + startAgain('Start again');
    // A code sent by SMS is not enough on its own to replace a password (SIM swap): the birth date
    // on the account is asked for too and checked together with the code (audit M31).
    if (st?.otp) return `${topbar('Forgot password')}<div style="font-size:19px;font-weight:500;margin-top:6px">Confirm it's you</div><div class="faint" style="font-size:12px;margin-top:4px">Enter your birth date, then the 6-digit code we sent to ${esc(st.otp.destinationMasked)} if the account exists.</div>
      <label class="field" style="margin-top:18px"><span class="field-label">Birth date</span><input class="input" type="date" name="birthDate" required autocomplete="bday"></label>
      <div class="field-label" style="margin-top:16px">Verification code</div><div style="margin-top:8px">${otpHtml()}</div><div class="field-help" id="otpMsg" style="text-align:center;margin-top:10px" aria-live="assertive"></div>${sandboxHint(st.otp)}${startAgain()}`;
    return `${topbar('Forgot password')}<div style="font-size:19px;font-weight:500;margin-top:6px">Reset your password</div><div class="faint" style="font-size:12px;margin-top:4px">We'll send a code to the mobile number on your account.</div>
      <form id="f" class="stack gap-12" style="margin-top:18px" novalidate><label class="field"><span class="field-label">Mobile number or email</span><div class="input-wrap">${icon('i-user')}<input class="input" name="identifier" required autofocus placeholder="09XX XXX XXXX"></div></label>
      <button class="btn btn-lime btn-lg btn-block" data-busy="Sending">Send code</button></form>`;
  },
  mount(ctx) {
    const st = S.flow.reset;
    wireStartAgain(ctx, 'reset');
    if (st?.token) return wireNewPassword(ctx, st.token, 'reset');
    if (st?.otp) {
      const bd = $('[name="birthDate"]', ctx.el), say = m => { $('#otpMsg', ctx.el).textContent = m; $('#otpMsg', ctx.el).style.color = 'var(--red-400)'; };
      wireOtp(ctx.el, async (code, reset) => {
        if (!bd.value) { reset(); say('Enter your birth date first.'); bd.focus(); return; }
        try { const r = await api.post('/api/auth/forgot/verify', { challengeId: st.otp.challengeId, code, birthDate: bd.value }, { auth: false }); S.flow.reset = { token: r.resetToken }; ctx.refresh(); }
        catch (e) { say(e.message); reset(); }
      });
      bd.focus();
      return;
    }
    $('#f', ctx.el).onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      const d = formData(e.target); if (!d.identifier.trim()) return fieldErr(ctx.el, 'identifier', 'Enter your mobile number or email.');
      busy($('button', e.target), async () => { try { S.flow.reset = { otp: await api.post('/api/auth/forgot', d, { auth: false }) }; ctx.refresh(); } catch (err) { showErr(ctx.el, err); } });
    };
  }
});
route('/recover', {
  auth: 'public', cls: 'no-nav',
  render() {
    if (expired(S.flow.recover)) { S.flow.recover = null; toast('That code expired. Start again.'); }
    const st = S.flow.recover;
    if (st?.token) return newPasswordForm('Secure your account', 'All devices were signed out. Choose a new password.');
    if (st?.otp) return `${topbar('Account recovery')}<div style="font-size:19px;font-weight:500;margin-top:6px">Check your email</div><div class="faint" style="font-size:12px;margin-top:4px">Enter the code sent to ${esc(st.otp.destinationMasked)}.</div><div style="margin-top:22px">${otpHtml()}</div><div class="field-help" id="otpMsg" style="text-align:center;margin-top:10px"></div>${sandboxHint(st.otp)}${startAgain('Start again')}`;
    return `${topbar('Account recovery')}
      <div class="alert info">${icon('i-shield')}<div><div class="alert-title">Locked out or lost your phone?</div>Confirm your identity to unlock your account. All devices will be signed out.</div></div>
      <form id="f" class="stack gap-12" style="margin-top:14px" novalidate>
        <label class="field"><span class="field-label">Mobile number or email</span><input class="input" name="identifier" required autofocus></label>
        <label class="field"><span class="field-label">Birth date</span><input class="input" type="date" name="birthDate" required></label>
        <label class="field"><span class="field-label">Last 4 characters of your ID number</span><input class="input num" name="idLast4" maxlength="4" autocomplete="off" autocapitalize="characters" required></label>
        <button class="btn btn-lime btn-lg btn-block" data-busy="Checking">Continue</button></form>`;
  },
  mount(ctx) {
    const st = S.flow.recover;
    wireStartAgain(ctx, 'recover');
    if (st?.token) return wireNewPassword(ctx, st.token, 'recover');
    if (st?.otp) return wireOtp(ctx.el, async (code, reset) => {
      try { const r = await api.post('/api/auth/recover/verify', { challengeId: st.otp.challengeId, code }, { auth: false }); bioKey.clear(remembered.get()?.id); S.flow.recover = { token: r.resetToken }; ctx.refresh(); }
      catch (e) { $('#otpMsg', ctx.el).textContent = e.message; $('#otpMsg', ctx.el).style.color = 'var(--red-400)'; reset(); }
    });
    $('#f', ctx.el).onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      const d = formData(e.target);
      if (!d.birthDate) return fieldErr(ctx.el, 'birthDate', 'Enter your birth date.');
      if (!/^[A-Za-z0-9]{4}$/.test(d.idLast4.trim())) return fieldErr(ctx.el, 'idLast4', 'Enter the last 4 letters or digits of your ID number.');
      busy($('button.btn-lime', e.target), async () => { try { S.flow.recover = { otp: await api.post('/api/auth/recover', d, { auth: false }) }; ctx.refresh(); } catch (err) { showErr(ctx.el, err); } });
    };
  }
});

// ----- registration -----------------------------------------------------------------------------
// The form is kept as a draft in S.flow while the customer reads the terms or the privacy policy,
// so Back from those pages returns to it filled in (audit M2). Cleared once the account exists.
const regDraft = () => (S.flow.register ||= {});
route('/register', {
  auth: 'public', cls: 'no-nav',
  render: () => { const d = regDraft(); return `${topbar('Open an account')}
    <div style="font-size:19px;font-weight:500;margin-top:6px">Let's get you started</div><div class="faint" style="font-size:12px;margin-top:4px">It takes about 5 minutes. Have a valid government ID ready.</div>
    <form id="f" class="stack gap-12" style="margin-top:18px" novalidate>
      <label class="field"><span class="field-label">Mobile number</span><div class="input-wrap">${icon('i-phone')}<input class="input num" name="mobile" inputmode="tel" autocomplete="tel" placeholder="09XX XXX XXXX" value="${esc(d.mobile || '')}" required autofocus></div></label>
      <label class="field"><span class="field-label">Email</span><div class="input-wrap">${icon('i-mail')}<input class="input" type="email" name="email" autocomplete="email" placeholder="you@example.com" value="${esc(d.email || '')}" required></div></label>
      ${pwField('password', 'Password', 'At least 10 characters', 'Use letters and numbers, at least 10 characters.', 'new-password')}
      <label class="field"><span class="check"><input type="checkbox" name="acceptTerms"${d.acceptTerms ? ' checked' : ''}>I agree to the <a href="#/legal/terms">terms</a> and <a href="#/legal/privacy">privacy policy</a></span></label>
      <label class="check"><input type="checkbox" name="marketing"${d.marketing ? ' checked' : ''}>Send me product news and offers</label>
      <button class="btn btn-lime btn-lg btn-block" data-busy="Creating account">Continue</button>
    </form>
    <div class="faint" style="font-size:12px;text-align:center;margin-top:18px">Already have an account? <a href="#/login">Sign in</a></div>`; },
  mount(ctx) {
    const form = $('#f', ctx.el), draft = regDraft();
    // The password stays in memory only (never in storage) so it need not be typed again.
    if (draft.password) form.password.value = draft.password;
    const keep = () => { const v = formData(form); Object.assign(draft, { mobile: v.mobile, email: v.email, password: v.password, acceptTerms: !!v.acceptTerms, marketing: !!v.marketing }); };
    form.addEventListener('input', keep); form.addEventListener('change', keep);
    form.onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      const d = formData(e.target);
      const mob = d.mobile.replace(/[\s-]/g, '');
      if (!/^(09\d{9}|\+639\d{9})$/.test(mob)) return fieldErr(ctx.el, 'mobile', 'Enter a valid Philippine mobile number (09XX XXX XXXX).');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email)) return fieldErr(ctx.el, 'email', 'Enter a valid email address.');
      if (d.password.length < 10 || !/[a-z]/i.test(d.password) || !/\d/.test(d.password)) return fieldErr(ctx.el, 'password', 'Use at least 10 characters with letters and numbers.');
      if (!d.acceptTerms) return fieldErr(ctx.el, 'acceptTerms', 'Please accept the terms and privacy policy.');
      busy($('button.btn-lime', e.target), async () => {
        try {
          const r = await api.post('/api/auth/register', { mobile: mob, email: d.email, password: d.password, acceptTerms: true, marketing: !!d.marketing, ...dev() }, { auth: false });
          S.flow.register = null;
          signedIn(r); await loadMe(); S.flow.otp = r.otp; go('/onboarding/verify', { replace: true });
        } catch (err) { showErr(ctx.el, err); }
      });
    };
  }
});

// ----- onboarding ---------------------------------------------------------------------------------
// Same order as the server's Kyc.STEPS (contact = 'verify' here; 'submitted' has no screen).
const STEPS = ['verify', 'personal', 'address', 'employment', 'identity', 'selfie', 'pin', 'biometric', 'review'];
const STEP_OF = { contact: 'verify', personal: 'personal', address: 'address', employment: 'employment', identity: 'identity', selfie: 'selfie', pin: 'pin', biometric: 'biometric', review: 'review' };
/** Previous onboarding step for Back (audit M3). Contact verification cannot be redone, so the
 *  first editable step (personal) has no Back; the X saves and exits. */
const prevStep = cur => { const i = STEPS.indexOf(cur); return i > 1 ? '/onboarding/' + STEPS[i - 1] : null; };
const obBack = cur => ctx => (ctx.query.return === 'review' ? '/onboarding/review' : prevStep(cur));
const steps = cur => { const i = STEPS.indexOf(cur); return `<div class="row gap-6" style="margin:2px 0 16px">${STEPS.map((_, k) => `<span style="flex:1;height:4px;border-radius:4px;background:var(${k <= i ? '--lime-400' : '--s4'})"></span>`).join('')}<span class="faint" style="font-size:11px;margin-left:8px;white-space:nowrap">Step ${i + 1} of ${STEPS.length}</span></div>`; };
const head = (title, sub) => `<div style="font-size:19px;font-weight:500">${esc(title)}</div><div class="faint" style="font-size:12px;margin-top:4px">${esc(sub)}</div>`;
const obTop = (title, cur, ctx) => `${topbar(title, { back: !!(ctx?.query.return === 'review' || prevStep(cur)), right: `<button class="ib" aria-label="Save and exit" id="obExit">${icon('i-x')}</button>` })}${steps(cur)}`;
function wireExit(ctx) {
  const b = $('#obExit', ctx.el);
  if (b) b.onclick = async () => { if (await dialog({ icon: 'i-info', tone: 'lime', title: 'Continue later?', text: 'Your progress is saved. Sign in again to pick up where you left off.', confirm: 'Sign out', confirmCls: 'btn-lime', cancel: 'Stay' })) (await import('../app.js')).signOut(); };
}
const opts = (list, sel) => list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
/** After saving a step: the next step, or straight back to the review when the customer came from
 *  its "Edit" (?return=review), so one section can be fixed without redoing the wizard (audit M4). */
const nextOf = (ctx, next) => '/onboarding/' + (ctx.query.return === 'review' ? 'review' : next);
async function saveStep(ctx, form, path, next) {
  clearErrs(ctx.el);
  const btn = $('button.btn-lime', form);
  await busy(btn, async () => {
    try { await api.put('/api/onboarding/' + path, formData(form)); go(nextOf(ctx, next), { replace: true }); }
    catch (e) { showErr(ctx.el, e); }
  });
}

route('/onboarding', {
  auth: 'onboarding', cls: 'no-nav',
  async render() {
    const s = await api.get('/api/onboarding/status');
    S.me = { ...S.me, ...s.user };
    if (s.userStatus === 'active') go('/onboarding/success', { replace: true });
    else if (s.userStatus === 'pending_review') go('/onboarding/pending', { replace: true });
    else if (s.userStatus === 'rejected') go('/onboarding/rejected', { replace: true });
    else go('/onboarding/' + (STEP_OF[s.step] || 'verify'), { replace: true });
    return '';
  }
});

const maskTo = ch => ch === 'sms' ? `your mobile number ending ${String(S.me?.mobile || '').slice(-4)}` : `your email ${String(S.me?.email || '').replace(/^(.).*(@.*)$/, '$1•••$2')}`;
route('/onboarding/verify', {
  auth: 'onboarding', cls: 'no-nav',
  async render() {
    const me = S.me;
    const ch = !me.mobileVerified ? 'sms' : !me.emailVerified ? 'email' : null;
    if (!ch) { go('/onboarding/personal', { replace: true }); return ''; }
    if (!S.flow.otp || S.flow.otp.channel !== ch) {
      // After a refresh during the resend cooldown the code sent moments ago is still valid: show
      // that instead of failing, with a working resend timer (audit M5). The server matches the
      // code to the latest one sent to this customer.
      try { S.flow.otp = await api.post('/api/onboarding/otp/send', { channel: ch }); }
      catch (e) {
        if (e.code !== 'otp_cooldown') throw e;
        S.flow.otp = { channel: ch, challengeId: null, destinationMasked: maskTo(ch), resendAt: Date.now() + (e.extra?.retryAfterMs || 30000), earlier: true };
      }
    }
    const o = S.flow.otp;
    return `${obTop(ch === 'sms' ? 'Verify mobile' : 'Verify email', 'verify')}
      <div class="stack" style="align-items:center;text-align:center"><span class="tile soft-green green" style="width:56px;height:56px;border-radius:50%">${icon(ch === 'sms' ? 'i-phone' : 'i-mail', 'ic ic-lg')}</span>
      <div style="font-size:19px;font-weight:500;margin-top:14px">${ch === 'sms' ? 'Verify your mobile number' : 'Verify your email'}</div>
      <div class="faint" style="font-size:12px;margin-top:4px;max-width:260px">${o.earlier ? `A code was already sent to ${esc(o.destinationMasked)}. Enter it, or request a new one when the timer ends.` : `Enter the 6-digit code sent to ${esc(o.destinationMasked)}.`}</div></div>
      <div style="margin-top:22px">${otpHtml()}</div><div class="field-help" id="otpMsg" style="text-align:center;margin-top:10px" aria-live="assertive"></div>
      <div class="row" style="justify-content:center;margin-top:6px"><button class="btn btn-ghost btn-xs" id="resend">Resend code</button></div>${sandboxHint(o)}`;
  },
  mount(ctx) {
    wireExit(ctx);
    const o = S.flow.otp; if (!o) return;
    const rb = $('#resend', ctx.el); resendTimer(ctx, rb, o.resendAt ? o.resendAt - Date.now() : 30000);
    rb.onclick = async () => { try { S.flow.otp = await api.post('/api/onboarding/otp/send', { channel: o.channel }); toast('New code sent', 'pos'); ctx.refresh(); } catch (e) { toast(e.message, 'neg'); if (e.code === 'otp_cooldown') resendTimer(ctx, rb, e.extra?.retryAfterMs || 30000); } };
    wireOtp(ctx.el, async (code, reset) => {
      try {
        const r = await api.post('/api/onboarding/otp/verify', { challengeId: o.challengeId || undefined, channel: o.channel, code });
        toast(r.verified === 'mobile' ? 'Mobile number verified' : 'Email verified', 'pos');
        if (r.verified === 'mobile') S.me.mobileVerified = true; else S.me.emailVerified = true;
        S.flow.otp = r.next || null; ctx.refresh();
      } catch (e) { $('#otpMsg', ctx.el).textContent = e.message; $('#otpMsg', ctx.el).style.color = 'var(--red-400)'; reset(); }
    });
  }
});

route('/onboarding/personal', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('personal'),
  async render(ctx) {
    const p = (await api.get('/api/me')).profile;
    return `${obTop('Personal information', 'personal', ctx)}${head('Tell us about you', 'Enter your name exactly as it appears on your government ID.')}
      <form id="f" class="stack gap-12" style="margin-top:16px" novalidate>
        <label class="field"><span class="field-label">First name</span><input class="input" name="firstName" autocomplete="given-name" value="${esc(p.firstName || '')}" required autofocus></label>
        <label class="field"><span class="field-label">Middle name (optional)</span><input class="input" name="middleName" autocomplete="additional-name" value="${esc(p.middleName || '')}"></label>
        <label class="field"><span class="field-label">Last name</span><input class="input" name="lastName" autocomplete="family-name" value="${esc(p.lastName || '')}" required></label>
        <label class="field"><span class="field-label">Birth date</span><input class="input" type="date" name="birthDate" value="${esc(p.birthDate || '')}" required><span class="field-help">You must be at least 18.</span></label>
        <div class="grid grid-2" style="gap:8px">
          <label class="field"><span class="field-label">Nationality</span><select class="input" name="nationality">${opts(['Filipino', 'Other'], p.nationality || 'Filipino')}</select></label>
          <label class="field"><span class="field-label">Gender</span><select class="input" name="gender">${opts([['', 'Prefer not to say'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']], p.gender || '')}</select></label>
        </div>
        <button class="btn btn-lime btn-lg btn-block" data-busy="Saving">Continue</button></form>`;
  },
  mount(ctx) { wireExit(ctx); $('#f', ctx.el).onsubmit = e => { e.preventDefault(); saveStep(ctx, e.target, 'personal', 'address'); }; }
});

route('/onboarding/address', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('address'),
  async render(ctx) {
    const p = (await api.get('/api/me')).profile;
    return `${obTop('Address', 'address', ctx)}${head('Where do you live?', 'Use your current home address.')}
      <form id="f" class="stack gap-12" style="margin-top:16px" novalidate>
        <label class="field"><span class="field-label">House number, street, subdivision</span><input class="input" name="addressLine" autocomplete="street-address" value="${esc(p.addressLine || '')}" required autofocus></label>
        <label class="field"><span class="field-label">Barangay</span><input class="input" name="barangay" value="${esc(p.barangay || '')}"></label>
        <label class="field"><span class="field-label">City or municipality</span><input class="input" name="city" autocomplete="address-level2" value="${esc(p.city || '')}" required></label>
        <div class="grid grid-2" style="gap:8px">
          <label class="field"><span class="field-label">Province</span><input class="input" name="province" autocomplete="address-level1" value="${esc(p.province || '')}" required></label>
          <label class="field"><span class="field-label">Postal code</span><input class="input num" name="postalCode" inputmode="numeric" maxlength="4" autocomplete="postal-code" value="${esc(p.postalCode || '')}" required></label>
        </div>
        <button class="btn btn-lime btn-lg btn-block" data-busy="Saving">Continue</button></form>`;
  },
  mount(ctx) { wireExit(ctx); $('#f', ctx.el).onsubmit = e => { e.preventDefault(); if (!/^\d{4}$/.test(e.target.postalCode.value)) return fieldErr(ctx.el, 'postalCode', 'Postal codes have 4 digits.'); saveStep(ctx, e.target, 'address', 'employment'); }; }
});

route('/onboarding/employment', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('employment'),
  async render(ctx) {
    const [me, o] = await Promise.all([api.get('/api/me'), api.get('/api/onboarding/options', { auth: false })]);
    const p = me.profile;
    return `${obTop('Employment and income', 'employment', ctx)}${head('Work and income', 'Required by anti-money laundering rules. We keep it private.')}
      <form id="f" class="stack gap-12" style="margin-top:16px" novalidate>
        <label class="field"><span class="field-label">Employment status</span><select class="input" name="employmentStatus" required>${opts([['', 'Choose one'], ['employed', 'Employed'], ['self_employed', 'Self-employed / freelancer'], ['business_owner', 'Business owner'], ['ofw', 'Overseas Filipino worker'], ['student', 'Student'], ['retired', 'Retired'], ['unemployed', 'Not employed']], p.employmentStatus || '')}</select></label>
        <label class="field"><span class="field-label">Occupation</span><input class="input" name="occupation" value="${esc(p.occupation || '')}" placeholder="e.g. Graphic designer"></label>
        <label class="field"><span class="field-label">Employer or business name (optional)</span><input class="input" name="employer" value="${esc(p.employer || '')}"></label>
        <label class="field"><span class="field-label">Monthly income</span><select class="input" name="incomeBand" required>${opts([['', 'Choose a range'], ...o.incomeBands.map(b => [b, b])], p.incomeBand || '')}</select></label>
        <label class="field"><span class="field-label">Main source of funds</span><select class="input" name="sourceOfFunds" required>${opts([['', 'Choose one'], ['salary', 'Salary'], ['business', 'Business income'], ['remittance', 'Remittances'], ['pension', 'Pension'], ['allowance', 'Allowance'], ['investments', 'Investments'], ['other', 'Other']], p.sourceOfFunds || '')}</select></label>
        <button class="btn btn-lime btn-lg btn-block" data-busy="Saving">Continue</button></form>`;
  },
  mount(ctx) { wireExit(ctx); $('#f', ctx.el).onsubmit = e => { e.preventDefault(); saveStep(ctx, e.target, 'employment', 'identity'); }; }
});

/** Downscale an image file / canvas into a JPEG data URL under the server's size cap. */
function toJpeg(src, max = 1280, q = 0.82) {
  return new Promise((res, rej) => {
    const draw = img => { const s = Math.min(1, max / Math.max(img.width || img.videoWidth, img.height || img.videoHeight)); const w = Math.round((img.width || img.videoWidth) * s), h = Math.round((img.height || img.videoHeight) * s); const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h); res(c.toDataURL('image/jpeg', q)); };
    if (src instanceof HTMLVideoElement) return draw(src);
    const img = new Image(); img.onload = () => { draw(img); URL.revokeObjectURL(img.src); }; img.onerror = () => rej(new Error('That file is not an image.')); img.src = URL.createObjectURL(src);
  });
}

route('/onboarding/identity', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('identity'),
  async render(ctx) {
    const o = await api.get('/api/onboarding/options', { auth: false });
    S.flow.idTypes = o.idTypes;
    return `${obTop('Identity verification', 'identity', ctx)}${head('Add a government ID', 'Take a clear photo of the front. Make sure all text is readable and nothing is covered.')}
      <form id="f" class="stack gap-12" style="margin-top:16px" novalidate>
        <label class="field"><span class="field-label">ID type</span><select class="input" name="idType" required>${opts([['', 'Choose an ID'], ...o.idTypes.map(t => [t.code, t.name])])}</select></label>
        <label class="field"><span class="field-label">ID number</span><input class="input num" name="idNumber" autocomplete="off" required><span class="field-help" id="idHint">Choose an ID type first.</span></label>
        <div class="field"><span class="field-label">Photo of the front of your ID</span>
          <img class="id-preview" id="idPrev" alt="" hidden>
          <label class="btn btn-dark btn-block" style="margin-top:4px" for="idFile">${icon('i-scan', 'ic ic-sm')}<span id="idBtn">Take or upload photo</span></label>
          <input type="file" id="idFile" name="idImage" accept="image/*" capture="environment" class="sr-only">
          <span class="field-help">JPG or PNG. Your photo is only used to verify your identity.</span></div>
        ${S.config.sandbox ? `<div class="alert info">${icon('i-info')}<div><div class="alert-title">Sandbox outcomes</div>ID numbers ending in 000 are rejected and ending in 999 go to manual review. Anything else is approved.</div></div>` : ''}
        <button class="btn btn-lime btn-lg btn-block" data-busy="Uploading">Continue</button></form>`;
  },
  mount(ctx) {
    wireExit(ctx);
    let image = null;
    const f = $('#f', ctx.el);
    f.idType.onchange = () => { const t = S.flow.idTypes.find(x => x.code === f.idType.value); $('#idHint', ctx.el).textContent = t ? `Format: ${t.hint}` : 'Choose an ID type first.'; $('#idHint', ctx.el).dataset.orig = $('#idHint', ctx.el).textContent; };
    $('#idFile', ctx.el).onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      try { image = await toJpeg(file); $('#idPrev', ctx.el).src = image; $('#idPrev', ctx.el).hidden = false; $('#idBtn', ctx.el).textContent = 'Retake photo'; clearErrs(ctx.el); }
      catch (err) { fieldErr(ctx.el, 'idImage', err.message); }
    };
    f.onsubmit = e => {
      e.preventDefault(); clearErrs(ctx.el);
      if (!f.idType.value) return fieldErr(ctx.el, 'idType', 'Choose an ID type.');
      if (!f.idNumber.value.trim()) return fieldErr(ctx.el, 'idNumber', 'Enter your ID number.');
      if (!image) return fieldErr(ctx.el, 'idImage', 'Add a photo of the front of your ID.');
      busy($('button.btn-lime', f), async () => {
        try { await api.put('/api/onboarding/identity', { idType: f.idType.value, idNumber: f.idNumber.value.trim(), frontImage: image }); go(nextOf(ctx, 'selfie'), { replace: true }); }
        catch (err) { showErr(ctx.el, err); }
      });
    };
  }
});

// selfie with guided liveness prompts (frames sent to the e-KYC provider for passive liveness)
const LIVENESS = ['Look straight at the camera', 'Turn your head slightly to the left', 'Now slowly blink'];
route('/onboarding/selfie', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('selfie'),
  render: ctx => `${obTop('Selfie and liveness', 'selfie', ctx)}${head('Take a quick selfie', 'We compare it with your ID and check that it is really you. Remove glasses and hats.')}
    <div class="selfie-view" style="margin-top:20px" id="sv"><video id="vid" playsinline muted autoplay></video></div>
    <div style="text-align:center;font-size:15px;font-weight:500;margin-top:16px;min-height:22px" id="prompt" aria-live="assertive">Allow camera access to begin</div>
    <div class="row gap-6" style="justify-content:center;margin-top:10px" id="ticks">${LIVENESS.map(() => `<span style="width:28px;height:4px;border-radius:4px;background:var(--s4)"></span>`).join('')}</div>
    <div class="stack gap-8" style="margin-top:22px">
      <button class="btn btn-lime btn-lg btn-block" id="start">Start liveness check</button>
      <label class="btn btn-ghost btn-block" for="selfieFile" id="fallback" hidden>Camera not working? Upload selfies</label>
      <input type="file" id="selfieFile" accept="image/*" capture="user" multiple class="sr-only">
    </div>`,
  async mount(ctx) {
    wireExit(ctx);
    const video = $('#vid', ctx.el); let stream = null;
    let left = false;
    const stop = () => stream?.getTracks().forEach(t => t.stop());
    // Leaving the screen in any way (Back, X, go(), lock) turns the camera off (audit H9).
    ctx.onLeave(() => { left = true; stop(); });
    const submit = async frames => {
      try { await api.put('/api/onboarding/selfie', { frames }); stop(); toast('Selfie captured', 'pos'); go(nextOf(ctx, 'pin'), { replace: true }); }
      catch (e) { toast(e.message, 'neg'); }
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 480, height: 480 }, audio: false });
      if (left) return stop();          // the customer left while the permission prompt was open
      video.srcObject = stream; $('#prompt', ctx.el).textContent = 'Center your face in the circle';
    } catch {
      $('#prompt', ctx.el).textContent = 'Camera unavailable'; $('#start', ctx.el).disabled = true; $('#fallback', ctx.el).hidden = false;
    }
    $('#start', ctx.el).onclick = async () => {
      const btn = $('#start', ctx.el); btn.disabled = true;
      const frames = [], ticks = $$('#ticks span', ctx.el);
      for (let i = 0; i < LIVENESS.length; i++) {
        $('#prompt', ctx.el).textContent = LIVENESS[i];
        await new Promise(r => setTimeout(r, 1400));
        frames.push(await toJpeg(video, 320, 0.7));
        ticks[i].style.background = 'var(--lime-400)';
      }
      $('#prompt', ctx.el).textContent = 'Checking…';
      await submit(frames); btn.disabled = false;
    };
    $('#selfieFile', ctx.el).onchange = async e => {
      const files = [...e.target.files].slice(0, 3);
      if (files.length < 2) return toast('Choose at least 2 selfies taken a moment apart.', 'neg');
      submit(await Promise.all(files.map(f => toJpeg(f, 320, 0.7))));
    };
  }
});

// create banking PIN (kit pin-dots + keypad)
function pinFlow(ctx, { onDone }) {
  let first = null, pin = '';
  const dots = $$('#pinDots i', ctx.el), msg = $('#pinMsg', ctx.el), title = $('#pinTitle', ctx.el);
  const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const shake = t => { $('#pinDots', ctx.el).classList.add('shake'); setTimeout(() => $('#pinDots', ctx.el)?.classList.remove('shake'), 400); msg.textContent = t; msg.style.color = 'var(--red-400)'; };
  keypad($('#pinPad', ctx.el), async k => {
    if (k === 'del') pin = pin.slice(0, -1); else if (k !== 'bio' && pin.length < 6) pin += k;
    paint();
    if (pin.length < 6) return;
    const p = pin; pin = ''; setTimeout(paint, 150);
    if (!first) {
      if (/^(\d)\1{5}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p)) return shake('Avoid repeated or sequential digits.');
      first = p; title.textContent = 'Confirm your PIN'; msg.textContent = 'Enter the same 6 digits again'; msg.style.color = '';
    } else if (p !== first) { first = null; title.textContent = 'Create your banking PIN'; shake("PINs didn't match. Start again."); }
    else { try { await onDone(p); } catch (e) { first = null; title.textContent = 'Create your banking PIN'; shake(e.message); } }
  }, { bio: false });
}
route('/onboarding/pin', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('pin'),
  render: ctx => `${obTop('Security', 'pin', ctx)}<div class="stack" style="align-items:center;text-align:center;margin-top:8px">
      <span class="tile lime" style="width:56px;height:56px;border-radius:50%">${icon('i-lock', 'ic ic-lg')}</span>
      <div style="font-size:19px;font-weight:500;margin-top:14px" id="pinTitle">Create your banking PIN</div>
      <div class="faint" style="font-size:12px;margin-top:4px" id="pinMsg">You'll use it to unlock the app and approve payments</div>
      <div class="pin-dots" id="pinDots" style="margin-top:24px"><i></i><i></i><i></i><i></i><i></i><i></i></div></div>
    <div class="keypad" id="pinPad" style="position:absolute;left:22px;right:22px;bottom:40px"></div>`,
  mount(ctx) {
    wireExit(ctx);
    pinFlow(ctx, { onDone: async pin => { await api.put('/api/onboarding/pin', { pin, confirm: pin }); toast('PIN created', 'pos'); go('/onboarding/biometric', { replace: true }); } });
  }
});
route('/onboarding/biometric', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('biometric'),
  render: ctx => `${obTop('Biometrics', 'biometric', ctx)}<div class="stack" style="align-items:center;text-align:center;margin-top:20px">
      <span class="tile lime" style="width:80px;height:80px;border-radius:50%">${icon('i-fingerprint', 'ic ic-xl')}</span>
      <div style="font-size:19px;font-weight:500;margin-top:18px">Unlock with Face ID or fingerprint</div>
      <div class="faint" style="font-size:12px;margin-top:6px;max-width:270px">Faster sign-in and payment approval on this device. Your biometric data never leaves your phone.</div></div>
    <div class="stack gap-8" style="margin-top:34px"><button class="btn btn-lime btn-lg btn-block" id="on">Turn on biometrics</button><button class="btn btn-ghost btn-block" id="skip">Not now</button></div>`,
  mount(ctx) {
    wireExit(ctx);
    $('#on', ctx.el).onclick = async () => {
      const { sheet } = await import('../app.js');
      const s = sheet('<div style="min-height:230px"></div>');
      const ok = await biometricPrompt(); s.close();
      if (!ok) return;
      try {
        const r = await api.post('/api/onboarding/biometric', { enabled: true });
        if (await bioKey.set(S.me.id, r.deviceSecret)) toast('Biometrics turned on', 'pos');
        else { await api.post('/api/security/biometric', { enabled: false }).catch(() => {}); toast('This browser cannot keep a biometric key. Use your PIN.', 'neu'); }
        go('/onboarding/review', { replace: true });
      }
      catch (e) { toast(e.message, 'neg'); }
    };
    $('#skip', ctx.el).onclick = async () => { try { await api.post('/api/onboarding/biometric', { enabled: false }); go('/onboarding/review', { replace: true }); } catch (e) { toast(e.message, 'neg'); } };
  }
});

const ID_NAMES = { philsys: 'PhilSys national ID', passport: 'Philippine passport', drivers: "Driver's license", umid: 'UMID', prc: 'PRC ID' };
route('/onboarding/review', {
  auth: 'onboarding', cls: 'no-nav', back: obBack('review'),
  async render(ctx) {
    const r = await api.get('/api/onboarding/review');
    const p = r.profile || {}, k = r.kyc || {};
    const sec = (title, step, rows) => `<div class="m-sec"><h4>${title}</h4>${step ? `<button data-go="/onboarding/${step}?return=review">Edit</button>` : '<span class="tag tag-pos">Verified</span>'}</div><div class="m-card" style="padding:4px 16px">${rows.map(([a, b]) => `<div class="row" style="justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font-size:12.5px"><span class="faint">${a}</span><span style="text-align:right">${esc(b || '—')}</span></div>`).join('')}</div>`;
    return `${obTop('Review', 'review', ctx)}${head('Check your details', 'Make sure everything matches your ID before submitting.')}
      ${sec('Personal', 'personal', [['Name', [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(' ')], ['Birth date', p.birth_date], ['Nationality', p.nationality]])}
      ${sec('Contact', null, [['Mobile', r.user.mobile], ['Email', r.user.email]])}
      <p class="faint" style="font-size:11px;margin:6px 2px 0">Your mobile number and email are verified with a code, so they can't be edited here. You can change them in Profile once your account is open.</p>
      ${sec('Address', 'address', [['Address', [p.address_line, p.barangay].filter(Boolean).join(', ')], ['City', p.city], ['Province', p.province], ['Postal code', p.postal_code]])}
      ${sec('Work and income', 'employment', [['Status', (p.employment_status || '').replace(/_/g, ' ')], ['Occupation', p.occupation], ['Monthly income', p.income_band], ['Source of funds', p.source_of_funds]])}
      ${sec('Identity', 'identity', [['ID', ID_NAMES[k.id_type] || k.id_type], ['ID number', k.id_number_masked], ['ID photo', k.document_status === 'captured' ? 'Added' : 'Missing'], ['Selfie', k.selfie_status === 'captured' ? 'Added' : 'Missing']])}
      <label class="check" style="margin-top:16px;align-items:flex-start"><input type="checkbox" id="certify">I certify that the information is true and complete, and I consent to identity verification under the Data Privacy Act of 2012.</label>
      <button class="btn btn-lime btn-lg btn-block" style="margin-top:16px" id="submit" data-busy="Submitting">Submit application</button>`;
  },
  mount(ctx) {
    wireExit(ctx);
    $('#submit', ctx.el).onclick = e => {
      if (!$('#certify', ctx.el).checked) return toast('Please confirm the declaration first.', 'neg');
      busy(e.currentTarget, async () => {
        try { await api.post('/api/onboarding/submit'); go('/onboarding/pending', { replace: true }); }
        catch (err) { toast(err.message, 'neg'); if (err.extra?.missing?.length) go('/onboarding/' + (STEP_OF[err.extra.missing[0]] || 'verify')); }
      });
    };
  }
});

route('/onboarding/pending', {
  auth: 'onboarding', cls: 'no-nav',
  async render() {
    const s = await api.get('/api/onboarding/status');
    const manual = s.kycStatus === 'manual_review';
    return `<div class="full-center">${il('ml-loading', 'width:220px;height:165px')}
      <span class="tag tag-warn" style="margin-top:6px">${manual ? 'In manual review' : 'Verifying'}</span>
      <div style="font-size:19px;font-weight:500;margin-top:12px">${manual ? 'We need a closer look' : 'Verifying your identity'}</div>
      <p class="faint" style="font-size:12.5px;margin-top:6px;max-width:270px">${manual ? esc(s.reason || 'A compliance officer is reviewing your documents. This usually takes 1 business day. We will notify you.') : 'This usually takes less than a minute. You can keep this screen open.'}</p>
      <button class="btn btn-dark btn-sm" style="margin-top:18px" data-retry>${icon('i-refresh', 'ic ic-sm')}Check status</button>
      <button class="btn btn-ghost btn-xs" style="margin-top:8px" id="later">Sign out and check later</button></div>`;
  },
  mount(ctx) {
    $('#later', ctx.el).onclick = async () => (await import('../app.js')).signOut();
    const t = setInterval(async () => {
      try { const s = await api.get('/api/onboarding/status'); if (s.userStatus === 'active') { clearInterval(t); go('/onboarding/success', { replace: true }); } else if (s.userStatus === 'rejected') { clearInterval(t); go('/onboarding/rejected', { replace: true }); } } catch {}
    }, 3000);
    ctx.onLeave(() => clearInterval(t));
  }
});
route('/onboarding/success', {
  auth: 'any', cls: 'no-nav',
  async render() { await loadMe(); return `<div class="full-center">${il('ml-success', 'width:220px;height:165px')}<div style="font-size:22px;font-weight:500;margin-top:10px">Your account is ready</div><p class="faint" style="font-size:12.5px;margin-top:6px;max-width:270px">Identity verified. Your main account, savings account and virtual debit card are active.</p><button class="btn btn-lime btn-lg btn-block" style="margin-top:28px" data-go="/home">Go to my account</button></div>`; }
});
route('/onboarding/rejected', {
  auth: 'onboarding', cls: 'no-nav',
  async render() {
    const s = await api.get('/api/onboarding/status');
    return `<div class="full-center">${il('ml-error', 'width:220px;height:165px')}<span class="tag tag-neg" style="margin-top:6px">Not verified</span><div style="font-size:19px;font-weight:500;margin-top:12px">We couldn't verify your identity</div>
      <p class="faint" style="font-size:12.5px;margin-top:6px;max-width:270px">${esc(s.reason || 'Your documents could not be verified.')}</p>
      <div class="stack gap-8" style="width:100%;margin-top:24px"><button class="btn btn-lime btn-lg btn-block" id="retry">Try again with another photo or ID</button><button class="btn btn-ghost btn-block" data-go="/help">Get help</button></div></div>`;
  },
  mount(ctx) { $('#retry', ctx.el).onclick = async () => { try { await api.post('/api/onboarding/retry'); await loadMe(); go('/onboarding/identity', { replace: true }); } catch (e) { toast(e.message, 'neg'); } }; }
});
