// Profile hub and everything under it: personal info, address, contact change (OTP), security
// (biometrics, password, PIN, devices, sessions), limits, privacy, help, support, legal pages.
import { route, api, S, topbar, sheet, dialog, authorize, toast, signOut, loadMe, bioKey, go, back, tokens } from '../app.js';
import { $, $$, icon, esc, peso, initials, meta, keypad, emptyState, txRow, il, copy } from '../kit.js';
import { isNative, serverAddress } from '../server.js';

// ----- shared helpers ----------------------------------------------------------------------------
const brand = () => S.config.brandName || 'Averon';
const maskEmail = e => String(e || '').replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '•'.repeat(Math.min(5, b.length)) + c);
const maskMobile = m => String(m || '').replace(/^(\+63)?(\d*)(\d{4})$/, (_, p, mid, last) => `${p || ''} ••• ••• ${last}`.trim());
const prettyMobile = m => String(m || '').replace(/^\+63(\d{3})(\d{3})(\d{4})$/, '+63 $1 $2 $3');
const longDate = t => new Date(t).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
const chev = () => icon('i-chev-right', 'ic ic-sm faint');
const linkRow = (to, ic, tile, t, s = '') => `<button class="setting" data-go="${to}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${tile}">${icon(ic)}</span><div style="flex:1;min-width:0"><div class="t">${t}</div>${s ? `<div class="s">${s}</div>` : ''}</div>${chev()}</button>`;
const kv = (label, value, last = false) => `<div class="row" style="justify-content:space-between;gap:12px;padding:11px 0;${last ? '' : 'border-bottom:1px solid var(--line);'}font-size:12.5px"><span class="faint">${label}</span><span style="text-align:right">${value}</span></div>`;
const sec = t => `<div class="m-sec"><h4>${t}</h4></div>`;
const sandboxNote = () => `<div class="alert warn" style="margin-bottom:14px">${icon('i-alert')}<div><div class="alert-title">Sandbox draft — subject to legal and compliance review</div>This document is a placeholder for a test environment. It is not a binding agreement.</div></div>`;

/** Field-level error on a kit .field (label.field > input + .field-help). */
function fieldError(el, msg) {
  const f = el.closest('.field'); if (!f) return toast(msg, 'neg');
  let h = $('.field-help', f);
  if (!h) { h = document.createElement('span'); h.className = 'field-help'; f.appendChild(h); }
  if (h.dataset.orig === undefined) h.dataset.orig = h.textContent;
  f.classList.add('is-error'); h.textContent = msg;
  el.focus?.();
}
function clearErrors(root) {
  $$('.field.is-error', root).forEach(f => { f.classList.remove('is-error'); const h = $('.field-help', f); if (h && h.dataset.orig !== undefined) { h.textContent = h.dataset.orig; if (!h.textContent) h.remove(); } });
}
const busy = (btn, on, label) => { btn.disabled = on; if (on) { btn.dataset.l = btn.innerHTML; btn.innerHTML = `<span class="spinner" style="width:14px;height:14px"></span>${label || 'Saving'}`; } else if (btn.dataset.l) btn.innerHTML = btn.dataset.l; };

// ----- profile hub -------------------------------------------------------------------------------
route('/profile', {
  nav: 3,
  title: 'Profile',
  async render() {
    const me = await loadMe();
    const name = [me.firstName, me.lastName].filter(Boolean).join(' ') || 'Your profile';
    return `${topbar('Profile', { back: false, right: `<button class="ib${me.unread ? ' has-dot' : ''}" aria-label="Notifications${me.unread ? `, ${esc(me.unread)} unread` : ''}" data-go="/notifications">${icon('i-bell')}</button>` })}
      <div class="stack" style="align-items:center;text-align:center;margin-top:6px">
        <span class="avatar avatar-xl" aria-hidden="true">${esc(initials(name))}</span>
        <div style="font-size:17px;font-weight:500;margin-top:16px">${esc(name)}</div>
        <div class="faint num" style="font-size:12px;margin-top:2px">${esc(maskMobile(me.mobile))} · ${esc(maskEmail(me.email))}</div>
        ${me.status === 'active' ? '<span class="tag tag-pos" style="margin-top:10px">Verified customer</span>' : ''}
      </div>
      ${sec('Account')}
      <div class="group-list">
        ${linkRow('/profile/personal', 'i-user', '', 'Personal information', 'Name, birth date, employment')}
        ${linkRow('/profile/contact', 'i-phone', '', 'Contact details', 'Mobile number and email')}
        ${linkRow('/profile/address', 'i-home', '', 'Address', 'Where you live')}
      </div>
      ${sec('Security and preferences')}
      <div class="group-list">
        ${linkRow('/security', 'i-shield', 'lime', 'Security', 'Biometrics, password, PIN, devices')}
        ${linkRow('/limits', 'i-sliders', '', 'Transaction limits', 'Daily limits per channel')}
        ${linkRow('/notifications/settings', 'i-bell', '', 'Notifications', 'Payments, security, reminders')}
        ${linkRow('/privacy', 'i-lock', '', 'Privacy', 'Consent and your data')}
      </div>
      ${sec('Help')}
      <div class="group-list">
        ${linkRow('/help', 'i-help', '', 'Help center', 'Answers to common questions')}
        ${linkRow('/support', 'i-mail', '', 'Customer support', 'Your requests and new reports')}
        ${linkRow('/legal/terms', 'i-receipt', '', 'Terms and conditions')}
        ${linkRow('/legal/privacy', 'i-receipt', '', 'Privacy policy')}
      </div>
      ${isNative() ? `${sec('About')}
      <div class="group-list">
        ${linkRow('/server', 'i-globe', '', 'Server settings', esc(serverAddress() || 'Not set'))}
      </div>` : ''}
      <div class="group-list" style="margin-top:18px">
        <button class="setting" id="signOut" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile red">${icon('i-logout')}</span><div style="flex:1"><div class="t" style="color:var(--red-400)">Sign out</div></div></button>
        <button class="setting" id="forget" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile red">${icon('i-delete')}</span><div style="flex:1"><div class="t" style="color:var(--red-400)">Sign out and forget this device</div><div class="s">Removes quick unlock and biometrics here</div></div></button>
      </div>
      <div class="row gap-8" style="justify-content:center;margin-top:18px"><span class="faint" style="font-size:11px">${esc(brand())} mobile bank${S.config.version ? ' · version ' + esc(S.config.version) : ''}</span>${S.config.sandbox ? '<span class="tag tag-warn">Sandbox</span>' : ''}</div>`;
  },
  mount(ctx) {
    $('#signOut', ctx.el).onclick = async () => {
      if (!await dialog({ icon: 'i-logout', title: 'Sign out?', text: 'You can unlock again with your PIN or biometrics on this device.', confirm: 'Sign out' })) return;
      signOut();
    };
    $('#forget', ctx.el).onclick = async () => {
      if (!await dialog({ icon: 'i-logout', title: 'Sign out and forget this device?', text: 'Next time you will need your mobile number, password and a verification code to sign in here.', confirm: 'Sign out and forget' })) return;
      signOut({ forget: true });
    };
  }
});

// ----- personal information ------------------------------------------------------------------------
const GENDERS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'];
const EMPLOYMENT = { employed: 'Employed', self_employed: 'Self-employed', business_owner: 'Business owner', student: 'Student', retired: 'Retired', unemployed: 'Not employed', ofw: 'Overseas Filipino worker' };
route('/profile/personal', {
  title: 'Personal information',
  async render() {
    const [me, opts] = await Promise.all([loadMe(), api.get('/api/onboarding/options')]);
    const p = me.profile || {};
    const full = [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ');
    const genders = p.gender && !GENDERS.includes(p.gender) ? [p.gender, ...GENDERS] : GENDERS;
    return `${topbar('Personal information')}
      <div class="m-card" style="padding:4px 16px">
        <div class="row" style="padding:12px 0 4px"><span style="font-size:14px;font-weight:500">Verified identity</span><span class="tag tag-pos ml-auto">Verified by ID</span></div>
        ${kv('Full name', esc(full || '—'))}
        ${kv('Birth date', p.birthDate ? `<span class="num">${longDate(p.birthDate + 'T00:00:00')}</span>` : '—')}
        ${kv('Nationality', esc(p.nationality || '—'), true)}
      </div>
      <div class="alert info" style="margin-top:10px">${icon('i-info')}<div>These details match your ID, so you can't edit them here. To correct them, <a href="#/support/new?category=general" data-go="/support/new?category=general">send a request to support</a>.</div></div>
      <form id="pForm" class="stack gap-12" novalidate>
        ${sec('About you')}
        <label class="field"><span class="field-label">Gender</span><select class="input" name="gender"><option value="">Not set</option>${genders.map(g => `<option${p.gender === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        ${sec('Employment')}
        <div class="m-card" style="padding:4px 16px">${kv('Employment status', esc(EMPLOYMENT[p.employmentStatus] || p.employmentStatus || '—'), true)}</div>
        <label class="field"><span class="field-label">Employer or business name</span><input class="input" name="employer" maxlength="80" value="${esc(p.employer || '')}" autocomplete="organization"></label>
        <label class="field"><span class="field-label">Occupation</span><input class="input" name="occupation" maxlength="60" value="${esc(p.occupation || '')}" autocomplete="organization-title"></label>
        <label class="field"><span class="field-label">Monthly income</span><select class="input" name="incomeBand">${p.incomeBand ? '' : '<option value="">Choose a range</option>'}${opts.incomeBands.map(b => `<option${p.incomeBand === b ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select><span class="field-help">Banks are required to keep this up to date.</span></label>
        <button class="btn btn-green btn-block btn-lg" style="margin-top:6px">Save changes</button>
      </form>`;
  },
  mount(ctx) {
    const f = $('#pForm', ctx.el);
    f.onsubmit = async e => {
      e.preventDefault(); clearErrors(f);
      if (!f.incomeBand.value) return fieldError(f.incomeBand, 'Choose an income range.');
      const btn = $('button.btn-green', f); busy(btn, true);
      try {
        await api.patch('/api/profile', { gender: f.gender.value, employer: f.employer.value.trim(), occupation: f.occupation.value.trim(), incomeBand: f.incomeBand.value });
        await loadMe(); toast('Personal information updated', 'pos'); busy(btn, false);
      } catch (err) { busy(btn, false); if (err.code === 'income_invalid') fieldError(f.incomeBand, err.message); else toast(err.message, 'neg'); }
    };
  }
});

// ----- address ------------------------------------------------------------------------------------
route('/profile/address', {
  title: 'Address',
  async render() {
    const p = (await loadMe()).profile || {};
    const fld = (name, label, val, attrs = '') => `<label class="field"><span class="field-label">${label}</span><input class="input" name="${name}" value="${esc(val || '')}" ${attrs}></label>`;
    return `${topbar('Address')}
      <p class="faint" style="font-size:12px;margin-bottom:12px">Use your current home address. We send cards and official letters here.</p>
      <form id="aForm" class="stack gap-12" novalidate>
        ${fld('addressLine', 'House number and street', p.addressLine, 'maxlength="120" autocomplete="address-line1" required')}
        ${fld('barangay', 'Barangay', p.barangay, 'maxlength="60" autocomplete="address-line2"')}
        ${fld('city', 'City or municipality', p.city, 'maxlength="60" autocomplete="address-level2" required')}
        ${fld('province', 'Province', p.province, 'maxlength="60" autocomplete="address-level1"')}
        <label class="field"><span class="field-label">Postal code</span><input class="input num" name="postalCode" value="${esc(p.postalCode || '')}" maxlength="4" inputmode="numeric" pattern="\\d{4}" autocomplete="postal-code"><span class="field-help">4 digits, for example 1634</span></label>
        <button class="btn btn-green btn-block btn-lg" style="margin-top:6px">Save address</button>
      </form>`;
  },
  mount(ctx) {
    const f = $('#aForm', ctx.el);
    f.postalCode.addEventListener('input', () => { f.postalCode.value = f.postalCode.value.replace(/\D/g, '').slice(0, 4); });
    f.onsubmit = async e => {
      e.preventDefault(); clearErrors(f);
      const v = k => f[k].value.trim();
      if (!v('addressLine')) return fieldError(f.addressLine, 'Enter your house number and street.');
      if (!v('city')) return fieldError(f.city, 'Enter your city or municipality.');
      if (!/^\d{4}$/.test(v('postalCode'))) return fieldError(f.postalCode, 'Postal codes have 4 digits.');
      const btn = $('button.btn-green', f); busy(btn, true);
      try {
        await api.patch('/api/profile', { addressLine: v('addressLine'), barangay: v('barangay'), city: v('city'), province: v('province'), postalCode: v('postalCode') });
        await loadMe(); toast('Address updated', 'pos'); back('/profile');
      } catch (err) {
        busy(btn, false);
        if (err.code === 'postal_invalid') fieldError(f.postalCode, err.message);
        else if (err.code === 'address_required') fieldError(f.addressLine, err.message);
        else toast(err.message, 'neg');
      }
    };
  }
});

// ----- contact details (change with PIN + OTP) ------------------------------------------------------
route('/profile/contact', {
  title: 'Contact details',
  async render() {
    await loadMe();
    return `${topbar('Contact details')}<div id="cHost">${contactList()}</div>`;
  },
  mount(ctx) {
    const host = $('#cHost', ctx.el);
    let st = { step: 'list' }, timer = null;
    ctx.onLeave(() => clearInterval(timer));
    const show = html => { clearInterval(timer); host.innerHTML = html; };
    const list = () => { st = { step: 'list' }; show(contactList()); };
    const valueStep = type => {
      st = { step: 'value', type };
      const mob = type === 'mobile';
      show(`<div style="font-size:17px;font-weight:500">${mob ? 'New mobile number' : 'New email address'}</div>
        <p class="faint" style="font-size:12px;margin-top:4px">We'll send a 6-digit code to confirm it's yours. You'll also need your banking PIN.</p>
        <form id="vForm" class="stack gap-12" style="margin-top:16px" novalidate>
          <label class="field"><span class="field-label">${mob ? 'Mobile number' : 'Email address'}</span><div class="input-wrap">${icon(mob ? 'i-phone' : 'i-mail')}<input class="input" name="value" ${mob ? 'type="tel" inputmode="tel" placeholder="0917 123 4567" autocomplete="tel"' : 'type="email" inputmode="email" placeholder="name@example.com" autocomplete="email"'} maxlength="${mob ? 16 : 120}" required autofocus></div><span class="field-help">${mob ? 'Philippine mobile number starting with 09 or +63' : 'Use an address only you can access'}</span></label>
          <button class="btn btn-green btn-block btn-lg">Send code</button>
          <button type="button" class="btn btn-ghost btn-block" id="vCancel">Cancel</button>
        </form>`);
      const f = $('#vForm', host);
      setTimeout(() => f.value.focus(), 50);
      $('#vCancel', host).onclick = list;
      f.onsubmit = async e => {
        e.preventDefault(); clearErrors(f);
        const raw = f.value.value.trim();
        if (mob && !/^(09\d{9}|\+?639\d{9})$/.test(raw.replace(/[\s-]/g, ''))) return fieldError(f.value, 'Enter an 11-digit mobile number, like 0917 123 4567.');
        if (!mob && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw)) return fieldError(f.value, 'Enter a valid email address.');
        const current = mob ? S.me.mobile : S.me.email;
        const norm = mob ? '+63' + raw.replace(/\D/g, '').replace(/^(63|0)/, '') : raw.toLowerCase();
        if (norm === current) return fieldError(f.value, `This is already your ${mob ? 'mobile number' : 'email'}.`);
        await start(type, raw, f.value);
      };
    };
    const start = async (type, value, inputEl) => {
      try {
        const otp = await authorize({ title: 'Confirm with your PIN', subtitle: `To change your ${type === 'mobile' ? 'mobile number' : 'email'}`, processing: 'Sending code' },
          auth => api.post('/api/profile/contact/start', { type, value, ...auth }));
        if (!otp) return;
        otpStep(type, value, otp);
      } catch (e) {
        if (inputEl && ['in_use', 'invalid_mobile', 'invalid_email', 'mobile_invalid', 'email_invalid'].includes(e.code)) fieldError(inputEl, e.message);
        else toast(e.message, 'neg');
      }
    };
    const otpStep = (type, value, otp) => {
      st = { step: 'otp', type, value, otp, sentAt: Date.now() };
      show(`<div style="font-size:17px;font-weight:500">Enter the code</div>
        <p class="faint" style="font-size:12px;margin-top:4px">We sent a 6-digit code to <span class="num">${esc(otp.destinationMasked || value)}</span>. It expires in 5 minutes.</p>
        <div class="field" id="otpField" style="margin-top:18px">
          <div class="otp" id="otp" style="justify-content:center">${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" inputmode="numeric" pattern="[0-9]*" aria-label="Digit ${i + 1}"${i === 0 ? ' autocomplete="one-time-code"' : ''}>`).join('')}</div>
          <span class="field-help" style="text-align:center">${otp.sandboxCode ? `Sandbox code: <span class="num">${esc(otp.sandboxCode)}</span>` : ''}</span>
        </div>
        <div class="faint" style="font-size:12px;text-align:center;margin-top:14px" id="resendWrap"></div>
        <button class="btn btn-green btn-block btn-lg" id="verify" style="margin-top:18px" disabled>Verify</button>
        <button class="btn btn-ghost btn-block" id="oCancel">Cancel</button>`);
      const boxes = $$('#otp input', host), code = () => boxes.map(b => b.value).join('');
      const verifyBtn = $('#verify', host);
      const sync = () => { verifyBtn.disabled = code().length !== 6; };
      boxes.forEach((b, i) => {
        b.addEventListener('input', () => {
          const d = b.value.replace(/\D/g, '');
          if (d.length > 1) { d.split('').slice(0, 6 - i).forEach((c, j) => { boxes[i + j].value = c; }); boxes[Math.min(5, i + d.length)].focus(); }
          else { b.value = d; if (d && i < 5) boxes[i + 1].focus(); }
          $('#otpField', host).classList.remove('is-error');
          sync(); if (code().length === 6) verify();
        });
        b.addEventListener('keydown', e => {
          if (e.key === 'Backspace' && !b.value && i > 0) { boxes[i - 1].value = ''; boxes[i - 1].focus(); e.preventDefault(); sync(); }
          if (e.key === 'ArrowLeft' && i > 0) boxes[i - 1].focus();
          if (e.key === 'ArrowRight' && i < 5) boxes[i + 1].focus();
        });
        b.addEventListener('paste', e => {
          const d = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, 6);
          if (!d) return; e.preventDefault();
          d.split('').forEach((c, j) => { if (boxes[j]) boxes[j].value = c; });
          boxes[Math.min(5, d.length)].focus(); sync(); if (code().length === 6) verify();
        });
      });
      setTimeout(() => boxes[0].focus(), 50);
      let verifying = false;
      async function verify() {
        if (verifying || code().length !== 6) return;
        verifying = true; busy(verifyBtn, true, 'Verifying');
        try {
          await api.post('/api/profile/contact/verify', { challengeId: st.otp.challengeId, code: code() });
          await loadMe();
          toast(type === 'mobile' ? 'Mobile number updated' : 'Email updated', 'pos');
          list();
        } catch (e) {
          verifying = false; busy(verifyBtn, false); sync();
          const fld = $('#otpField', host);
          if (!fld) return;
          fld.classList.add('is-error'); $('.field-help', fld).textContent = e.message + (st.otp.sandboxCode ? ` · Sandbox code: ${st.otp.sandboxCode}` : '');
          boxes.forEach(b => { b.value = ''; }); boxes[0].focus(); sync();
        }
      }
      verifyBtn.onclick = verify;
      $('#oCancel', host).onclick = list;
      const wrap = $('#resendWrap', host);
      const tick = () => {
        const left = Math.max(0, 30 - Math.floor((Date.now() - st.sentAt) / 1000));
        if (left) wrap.innerHTML = `Didn't get it? Resend in <span class="num">0:${String(left).padStart(2, '0')}</span>`;
        else {
          clearInterval(timer); wrap.innerHTML = `Didn't get it? <button class="btn btn-ghost btn-xs" id="resend">Resend code</button>`;
          // The PIN was already given for this change: a new code needs no second PIN (audit L26).
          $('#resend', host).onclick = async e => {
            const b = e.currentTarget; b.disabled = true;
            try { otpStep(type, value, await api.post('/api/profile/contact/resend', { challengeId: st.otp.challengeId })); toast('New code sent', 'pos'); }
            catch (err) { b.disabled = false; toast(err.message, 'neg'); if (err.code === 'otp_invalid') start(type, value, null); }
          };
        }
      };
      tick(); timer = setInterval(tick, 1000);
    };
    host.addEventListener('click', e => { const b = e.target.closest('[data-change]'); if (b) valueStep(b.dataset.change); });
  }
});
function contactList() {
  const me = S.me;
  const row = (type, ic, label, value, verified) => `<div class="setting"><span class="tile">${icon(ic)}</span><div style="flex:1;min-width:0"><div class="s">${label}</div><div class="t num" style="overflow:hidden;text-overflow:ellipsis">${esc(value || 'Not set')}</div>${verified ? '<span class="tag tag-pos" style="margin-top:4px">Verified</span>' : ''}</div><button class="btn btn-dark btn-xs" data-change="${type}" aria-label="Change ${label.toLowerCase()}">Change</button></div>`;
  return `<div class="group-list">${row('mobile', 'i-phone', 'Mobile number', prettyMobile(me.mobile), me.mobileVerified)}${row('email', 'i-mail', 'Email', me.email, me.emailVerified)}</div>
    <div class="alert info" style="margin-top:12px">${icon('i-shield')}<div><div class="alert-title">How changes are protected</div>We ask for your banking PIN and a code sent to the new number or email. Your old contact gets a notice too.</div></div>`;
}

// ----- security -------------------------------------------------------------------------------------
const ACTION = {
  'auth.login': 'Signed in', 'auth.login_failed': 'Failed sign-in attempt', 'auth.login_new_device_challenge': 'New device verification requested',
  'auth.logout': 'Signed out', 'auth.password_reset': 'Password reset', 'auth.pin_failed': 'Wrong PIN entered', 'auth.recovery': 'Account recovered',
  'auth.recovery_failed': 'Failed recovery attempt', 'auth.registered': 'Account created', 'security.biometric_enabled': 'Biometrics turned on',
  'security.biometric_disabled': 'Biometrics turned off', 'security.device_removed': 'Trusted device removed', 'security.password_changed': 'Password changed',
  'security.pin_changed': 'Banking PIN changed'
};
const actionLabel = a => ACTION[a] || (a.split('.').pop() || a).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
route('/security', {
  title: 'Security',
  async render(ctx) {
    const s = await api.get('/api/security');
    ctx.sec = s;
    const bioOn = s.biometricOnThisDevice && await bioKey.has(S.me?.id);
    const dev = d => `<div class="setting"><span class="tile${d.current ? ' lime' : ''}">${icon('i-phone')}</span><div style="flex:1;min-width:0"><div class="row gap-6"><span class="t">${esc(d.name)}</span>${d.current ? '<span class="tag tag-lime">This device</span>' : ''}</div><div class="s num">Trusted ${longDate(d.trustedAt)}${d.biometric ? ' · biometrics on' : ''}</div></div>${d.current ? '' : `<button class="btn btn-danger btn-xs" data-rmdev="${esc(d.id)}" data-name="${esc(d.name)}" aria-label="Remove ${esc(d.name)}">Remove</button>`}</div>`;
    const ses = x => `<div class="setting"><span class="tile${x.current ? ' lime' : ''}">${icon('i-globe')}</span><div style="flex:1;min-width:0"><div class="row gap-6"><span class="t">${esc(x.deviceName || 'Unknown device')}</span>${x.current ? '<span class="tag tag-lime">Current</span>' : ''}</div><div class="s num">${x.ip ? esc(x.ip) + ' · ' : ''}active ${meta(x.lastSeenAt || x.createdAt).replace('<i></i>', ' ')}</div></div>${x.current ? '' : `<button class="btn btn-danger btn-xs" data-rmses="${esc(x.id)}" data-name="${esc(x.deviceName || 'this session')}" aria-label="Sign out ${esc(x.deviceName || 'session')}">Sign out</button>`}</div>`;
    return `${topbar('Security')}
      <div class="group-list">
        <div class="setting"><span class="tile lime">${icon('i-fingerprint')}</span><div style="flex:1;min-width:0"><div class="t" id="bioLbl">Face ID or fingerprint</div><div class="s">Unlock and approve payments on this device</div></div><label class="switch lime"><input type="checkbox" id="bio" aria-labelledby="bioLbl"${bioOn ? ' checked' : ''}><span class="track"></span></label></div>
        ${linkRow('/security/password', 'i-lock', '', 'Change password', 'Used to sign in on new devices')}
        ${linkRow('/security/pin', 'i-dollar', '', 'Change banking PIN', '6 digits to approve payments')}
      </div>
      ${sec('Trusted devices')}
      ${s.devices.length ? `<div class="group-list">${s.devices.map(dev).join('')}</div>` : '<p class="faint" style="font-size:12px">No trusted devices.</p>'}
      ${sec('Active sessions')}
      ${s.sessions.length ? `<div class="group-list">${s.sessions.map(ses).join('')}</div>` : '<p class="faint" style="font-size:12px">No active sessions.</p>'}
      ${sec('Recent security activity')}
      ${s.recent.length ? `<div class="list">${s.recent.map(r => { const bad = /failed/.test(r.action); return `<div class="txn" style="cursor:default"><span class="tile ${bad ? 'soft-red red' : ''}">${icon(bad ? 'i-alert' : r.action.startsWith('auth.log') ? 'i-user' : 'i-shield')}</span><div class="txn-main"><div class="txn-name">${esc(actionLabel(r.action))}</div><div class="txn-meta num">${meta(r.createdAt)}${r.ip ? `<i></i>${esc(r.ip)}` : ''}</div></div></div>`; }).join('')}</div>` : emptyState({ il: 'ml-no-alerts', title: 'No recent activity', text: 'Sign-ins and security changes will show here.' })}
      <div class="alert info" style="margin-top:14px">${icon('i-info')}<div>See something you don't recognize? Remove the device, change your password and <a href="#/support/new?category=unauthorized" data-go="/support/new?category=unauthorized">report it</a>.</div></div>`;
  },
  mount(ctx) {
    const bio = $('#bio', ctx.el);
    bio.addEventListener('change', async () => {
      const on = bio.checked; bio.disabled = true;
      try {
        if (on) {
          await bioKey.clear(S.me.id); // a stale local key must not be offered: enabling needs the PIN
          const r = await authorize({ title: 'Turn on biometrics', subtitle: 'Enter your banking PIN to link this device', processing: 'Linking this device' },
            auth => api.post('/api/security/biometric', { enabled: true, pin: auth.pin }));
          if (!r) { bio.checked = false; return; }
          if (!await bioKey.set(S.me.id, r.deviceSecret)) {
            // The browser could not keep the key (no IndexedDB / WebCrypto): leave biometrics off.
            await api.post('/api/security/biometric', { enabled: false }).catch(() => {});
            bio.checked = false; toast('This browser cannot keep a biometric key. Use your PIN.', 'neg'); return;
          }
          toast('Biometrics turned on for this device', 'pos');
        } else {
          await api.post('/api/security/biometric', { enabled: false });
          await bioKey.clear(S.me.id);
          toast('Biometrics turned off', 'pos');
        }
      } catch (e) { bio.checked = !on; toast(e.message, 'neg'); }
      finally { bio.disabled = false; }
    });
    ctx.el.addEventListener('click', async e => {
      const d = e.target.closest('[data-rmdev]'), s = e.target.closest('[data-rmses]');
      if (d) {
        if (!await dialog({ icon: 'i-phone', title: `Remove ${d.dataset.name}?`, text: 'It will be signed out and will need a password and verification code to sign in again.', confirm: 'Remove device' })) return;
        try { await api.del('/api/security/devices/' + encodeURIComponent(d.dataset.rmdev)); toast('Device removed', 'pos'); ctx.refresh(); } catch (err) { toast(err.message, 'neg'); }
      }
      if (s) {
        if (!await dialog({ icon: 'i-logout', title: 'Sign out this session?', text: `${s.dataset.name} will be signed out right away.`, confirm: 'Sign out session' })) return;
        try { await api.del('/api/security/sessions/' + encodeURIComponent(s.dataset.rmses)); toast('Session signed out', 'pos'); ctx.refresh(); } catch (err) { toast(err.message, 'neg'); }
      }
    });
  }
});

// password
const pwRules = p => ({ len: p.length >= 10, letter: /[a-z]/i.test(p), digit: /\d/.test(p) });
route('/security/password', {
  title: 'Change password',
  render: () => `${topbar('Change password')}
    <p class="faint" style="font-size:12px;margin-bottom:14px">After you change it, other devices are signed out.</p>
    <form id="pwForm" class="stack gap-12" novalidate>
      <label class="field"><span class="field-label">Current password</span><input class="input" type="password" name="current" autocomplete="current-password" required></label>
      <label class="field" id="nextField"><span class="field-label">New password</span><input class="input" type="password" name="next" autocomplete="new-password" maxlength="128" required><span class="field-help" id="pwHint">At least 10 characters with letters and numbers.</span></label>
      <label class="field"><span class="field-label">Confirm new password</span><input class="input" type="password" name="confirm" autocomplete="new-password" maxlength="128" required></label>
      <label class="check"><input type="checkbox" id="showPw">Show passwords</label>
      <button class="btn btn-green btn-block btn-lg" style="margin-top:6px">Change password</button>
    </form>`,
  mount(ctx) {
    const f = $('#pwForm', ctx.el), hint = $('#pwHint', ctx.el), nf = $('#nextField', ctx.el);
    $('#showPw', ctx.el).onchange = e => ['current', 'next', 'confirm'].forEach(k => { f[k].type = e.target.checked ? 'text' : 'password'; });
    f.next.addEventListener('input', () => {
      const p = f.next.value, r = pwRules(p);
      nf.classList.remove('is-error', 'is-success');
      if (!p) { hint.textContent = 'At least 10 characters with letters and numbers.'; return; }
      const miss = [!r.len && `${10 - p.length} more character${10 - p.length > 1 ? 's' : ''}`, !r.letter && 'a letter', !r.digit && 'a number'].filter(Boolean);
      if (miss.length) hint.textContent = 'Add ' + miss.join(', ');
      else { nf.classList.add('is-success'); hint.textContent = p.length >= 14 && /[^a-z0-9]/i.test(p) ? 'Strong password' : 'Good password. Longer with a symbol is even stronger.'; }
      hint.dataset.orig = hint.textContent;
    });
    f.onsubmit = async e => {
      e.preventDefault(); clearErrors(f);
      const r = pwRules(f.next.value);
      if (!f.current.value) return fieldError(f.current, 'Enter your current password.');
      if (!r.len || !r.letter || !r.digit) { nf.classList.remove('is-success'); return fieldError(f.next, 'Use at least 10 characters with letters and numbers.'); }
      if (f.next.value === f.current.value) return fieldError(f.next, 'Choose a password you are not using now.');
      if (f.next.value !== f.confirm.value) return fieldError(f.confirm, 'The passwords do not match.');
      const btn = $('button.btn-green', f); busy(btn, true);
      try {
        await api.post('/api/security/password', { current: f.current.value, next: f.next.value });
        toast('Password changed. Other devices were signed out.', 'pos');
        go('/security', { replace: true });
      } catch (err) {
        busy(btn, false);
        if (err.code === 'wrong_password') fieldError(f.current, err.message);
        else if (['weak_password', 'same_password'].includes(err.code)) fieldError(f.next, err.message);
        else toast(err.message, 'neg');
      }
    };
  }
});

// banking PIN: current -> new -> confirm with kit pin-dots + keypad
const weakPin = p => /^(\d)\1{5}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);
route('/security/pin', {
  title: 'Change banking PIN',
  render: () => `${topbar('Change banking PIN')}
    <div class="stack" style="align-items:center;text-align:center;margin-top:10px">
      <span class="tile lime" style="width:56px;height:56px;border-radius:50%">${icon('i-lock', 'ic ic-lg')}</span>
      <div style="font-size:17px;font-weight:500;margin-top:16px" id="pinTitle">Enter your current PIN</div>
      <div class="faint" style="font-size:12px;margin-top:4px" id="pinSub">The 6-digit PIN you use to approve payments</div>
      <div class="row gap-6" style="width:160px;margin-top:16px" id="pinSteps" aria-hidden="true"><span style="flex:1;height:4px;border-radius:4px;background:var(--lime-400)"></span><span style="flex:1;height:4px;border-radius:4px;background:var(--s4)"></span><span style="flex:1;height:4px;border-radius:4px;background:var(--s4)"></span></div>
      <div class="pin-dots" id="pinDots" style="margin-top:22px" role="status" aria-label="0 of 6 digits entered"><i></i><i></i><i></i><i></i><i></i><i></i></div>
      <div class="faint" id="pinMsg" style="font-size:11px;min-height:16px;margin-top:12px" aria-live="assertive"></div>
    </div>
    <div class="keypad" id="pinPad" style="margin-top:14px"></div>`,
  mount(ctx) {
    const STEPS = [['Enter your current PIN', 'The 6-digit PIN you use to approve payments'], ['Create a new PIN', 'Avoid birthdays, repeated or sequential digits'], ['Confirm your new PIN', 'Enter the new PIN again']];
    let step = 0, pin = '', vals = [], busyNow = false;
    const dots = $$('#pinDots i', ctx.el), msg = $('#pinMsg', ctx.el);
    const paint = () => { dots.forEach((d, i) => d.classList.toggle('on', i < pin.length)); $('#pinDots', ctx.el).setAttribute('aria-label', `${pin.length} of 6 digits entered`); };
    const setStep = (n, m = '', err = false) => {
      step = n; pin = ''; paint();
      $('#pinTitle', ctx.el).textContent = STEPS[n][0]; $('#pinSub', ctx.el).textContent = STEPS[n][1];
      $$('#pinSteps span', ctx.el).forEach((s, i) => { s.style.background = i <= n ? 'var(--lime-400)' : 'var(--s4)'; });
      msg.textContent = m; msg.style.color = err ? 'var(--red-400)' : '';
      if (err) { const d = $('#pinDots', ctx.el); d.classList.add('shake'); setTimeout(() => d.classList.remove('shake'), 400); }
    };
    const done = async () => {
      if (step === 0) {
        const cur = pin;
        busyNow = true; msg.style.color = ''; msg.innerHTML = '<span class="spinner" style="width:14px;height:14px;color:var(--lime-400)"></span>';
        try { await api.post('/api/security/pin/verify', { pin: cur }); busyNow = false; vals[0] = cur; return setStep(1); }
        catch (e) {
          busyNow = false;
          if (e.code === 'pin_locked') { toast(e.message, 'neg'); return go('/security', { replace: true }); }
          return setStep(0, e.message, true);
        }
      }
      if (step === 1) { if (weakPin(pin)) return setStep(1, 'Avoid repeated or sequential digits.', true); if (pin === vals[0]) return setStep(1, 'Choose a PIN different from your current one.', true); vals[1] = pin; return setStep(2); }
      if (pin !== vals[1]) return setStep(1, "The PINs didn't match. Create your new PIN again.", true);
      busyNow = true; msg.style.color = ''; msg.innerHTML = '<span class="spinner" style="width:14px;height:14px;color:var(--lime-400)"></span>';
      try {
        await api.post('/api/security/pin', { currentPin: vals[0], newPin: vals[1], confirm: pin });
        toast('Banking PIN changed', 'pos');
        go('/security', { replace: true });
      } catch (e) {
        busyNow = false;
        if (e.code === 'wrong_pin') setStep(0, e.message, true);
        else if (e.code === 'pin_locked') { toast(e.message, 'neg'); go('/security', { replace: true }); }
        else if (['weak_pin', 'invalid_pin', 'same_pin', 'pin_mismatch'].includes(e.code)) setStep(1, e.message, true);
        else setStep(0, e.message, true);
      }
    };
    keypad($('#pinPad', ctx.el), k => {
      if (busyNow) return;
      if (k === 'del') pin = pin.slice(0, -1);
      else if (/^\d$/.test(k) && pin.length < 6) pin += k;
      else return;
      if (pin.length) { msg.textContent = ''; }
      paint();
      if (pin.length === 6) setTimeout(done, 120);
    }, { bio: false });
  }
});

// ----- limits ---------------------------------------------------------------------------------------
const CHANNEL = () => ({
  lux: [`${brand()} transfers`, 'i-send', 'lime'], instapay: ['InstaPay', 'i-cash-out', 'blue'], pesonet: ['PESONet', 'i-bank', 'blue'],
  bills: ['Bills payment', 'i-receipt', 'violet'], qr: ['QR payments', 'i-scan', 'cyan'], cash_out: ['Cash out', 'i-cash-out', 'red'], card: ['Card purchases', 'i-card', 'orange'],
  cash_in: ['Add money from linked banks', 'i-cash-in', 'green']
});
route('/limits', {
  title: 'Transaction limits',
  async render(ctx) {
    const limits = await api.get('/api/limits');
    ctx.limits = limits;
    if (!limits.length) return `${topbar('Transaction limits')}${emptyState({ il: 'ml-no-results', title: 'No limits to show', text: 'Limits appear once your account is active.' })}`;
    const C = CHANNEL();
    return `${topbar('Transaction limits')}
      <div class="alert info">${icon('i-info')}<div>Daily limits reset at midnight. You can lower a limit any time, or raise it back up to the standard maximum.</div></div>
      <div class="list" style="margin-top:12px">${limits.map(l => {
        const [name, ic, tile] = C[l.channel] || [l.channel, 'i-wallet', ''];
        const pct = l.dailyMinor ? Math.min(100, Math.round(l.usedMinor / l.dailyMinor * 100)) : 0;
        return `<div class="m-card" style="padding:14px">
          <div class="row gap-10"><span class="tile ${tile}">${icon(ic)}</span><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${esc(name)}</div><div class="faint num" style="font-size:11px">Up to ${peso(l.perTxnMinor, 0)} per transaction</div>${l.channel === 'card' ? '<div class="faint" style="font-size:11px;margin-top:2px">All your cards together. Each card also has its own daily limit in Cards → Card settings.</div>' : ''}</div>
            <button class="ib ib-sm" data-edit="${esc(l.channel)}" aria-label="Edit ${esc(name)} daily limit">${icon('i-edit')}</button></div>
          <div class="progress ${pct >= 90 ? 'red' : 'green'}" style="margin-top:12px" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(name)} used today"><i style="width:${pct}%"></i></div>
          <div class="row num" style="font-size:11px;margin-top:8px"><span class="faint">${peso(l.usedMinor, 0)} used today</span><span class="ml-auto">${peso(l.dailyMinor, 0)} daily</span></div>
        </div>`;
      }).join('')}</div>
      <button class="btn btn-dark btn-block" style="margin-top:16px" data-go="/support/new?category=limit_increase">${icon('i-trend-up', 'ic ic-sm')}Request a higher limit</button>`;
  },
  mount(ctx) {
    ctx.el.addEventListener('click', e => {
      const b = e.target.closest('[data-edit]'); if (!b) return;
      const l = ctx.limits.find(x => x.channel === b.dataset.edit); if (!l) return;
      const [name] = CHANNEL()[l.channel] || [l.channel];
      const min = Math.min(100000, l.maxDailyMinor), max = l.maxDailyMinor, step = 100000;
      let v = Math.max(min, Math.min(max, Math.round(l.dailyMinor / step) * step));
      const pct = x => max > min ? ((x - min) / (max - min) * 100).toFixed(1) + '%' : '100%';
      const s = sheet(`<div style="font-size:16px;font-weight:500">${esc(name)} daily limit</div>
        <div class="faint" style="font-size:12px;margin-top:2px">${peso(l.usedMinor, 0)} already used today</div>
        <div class="num" style="font-size:30px;font-weight:500;letter-spacing:-.02em;text-align:center;margin-top:18px" id="limVal" aria-live="polite">${peso(v, 0)}</div>
        <label class="field" style="margin-top:14px"><span class="sr-only">Daily limit</span><input type="range" class="range" id="limRange" min="${min}" max="${max}" step="${step}" value="${v}" style="--p:${pct(v)}" aria-valuetext="${peso(v, 0)}"></label>
        <div class="row faint num" style="font-size:11px;margin-top:8px"><span>${peso(min, 0)}</span><span class="ml-auto">${peso(max, 0)} max</span></div>
        <p class="field-help" style="margin-top:10px" id="limHelp"></p>
        <button class="btn btn-green btn-block btn-lg" id="limSave" style="margin-top:14px">Save limit</button>
        <button class="btn btn-ghost btn-block" id="limCancel">Cancel</button>`);
      const r = $('#limRange', s.el), help = $('#limHelp', s.el);
      const upd = () => {
        v = +r.value; r.style.setProperty('--p', pct(v)); r.setAttribute('aria-valuetext', peso(v, 0));
        $('#limVal', s.el).textContent = peso(v, 0);
        help.textContent = `Per transaction: up to ${peso(Math.min(l.maxPerTxnMinor, v), 0)}.${v < l.usedMinor ? ' You have already used more than this today, so new payments on this channel will be declined until tomorrow.' : ''}`;
      };
      upd(); r.addEventListener('input', upd);
      $('#limCancel', s.el).onclick = () => s.close();
      $('#limSave', s.el).onclick = async () => {
        if (v === l.dailyMinor) { s.close(); return; }
        try {
          const out = await authorize({ title: 'Confirm new limit', subtitle: `${name}: ${peso(v, 0)} a day`, processing: 'Updating your limit' },
            auth => api.put('/api/limits/' + encodeURIComponent(l.channel), { daily: (v / 100).toFixed(2), ...auth }));
          if (!out) return;
          toast(`${name} limit set to ${peso(out.dailyMinor, 0)} a day`, 'pos');
          ctx.refresh();
        } catch (err) { toast(err.message, 'neg'); }
      };
    });
  }
});

// ----- privacy -------------------------------------------------------------------------------------
route('/privacy', {
  title: 'Privacy',
  async render() {
    const p = (await loadMe()).profile || {};
    const para = t => `<p class="muted" style="font-size:12.5px;margin-top:6px">${t}</p>`;
    return `${topbar('Privacy')}
      <div class="group-list">
        <div class="setting"><span class="tile violet">${icon('i-gift')}</span><div style="flex:1;min-width:0"><div class="t" id="mkLbl">Marketing messages</div><div class="s">Offers from ${esc(brand())} and partners. You can change this any time.</div></div><label class="switch lime"><input type="checkbox" id="mk" aria-labelledby="mkLbl"${p.marketingConsent ? ' checked' : ''}><span class="track"></span></label></div>
        <button class="setting" id="export" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile">${icon('i-download')}</span><div style="flex:1;min-width:0"><div class="t">Request a copy of my data</div><div class="s">We prepare it and contact you through support</div></div>${chev()}</button>
        ${linkRow('/support/new?category=general', 'i-edit', '', 'Correct my information', 'Ask us to fix inaccurate data')}
        ${linkRow('/legal/privacy', 'i-receipt', '', 'Privacy policy', 'The full sandbox policy')}
      </div>
      ${sec('How we use your data')}
      <div class="m-card">
        ${para(`We handle your personal data under the principles of the Data Privacy Act of 2012 (Republic Act No. 10173): transparency, legitimate purpose and proportionality.`)}
        ${para('We use your identity, contact, device and transaction data to open and run your account, verify it is you, prevent fraud, meet anti-money laundering rules and send you service messages.')}
        ${para('Marketing messages are sent only with your consent. We never sell your data.')}
        ${para('You can ask to access, correct or delete your data, object to processing, or get a copy you can take elsewhere. You can also complain to the National Privacy Commission.')}
        <p class="faint" style="font-size:11px;margin-top:10px">Sandbox draft — subject to legal and compliance review.</p>
      </div>`;
  },
  mount(ctx) {
    const mk = $('#mk', ctx.el);
    mk.addEventListener('change', async () => {
      const on = mk.checked; mk.disabled = true;
      try { await api.patch('/api/profile', { marketingConsent: on }); if (S.me?.profile) S.me.profile.marketingConsent = on; toast(on ? 'You will get offers and promotions' : 'Marketing messages turned off', 'pos'); }
      catch (e) { mk.checked = !on; toast(e.message, 'neg'); }
      finally { mk.disabled = false; }
    });
    const ex = $('#export', ctx.el);
    ex.onclick = async () => {
      if (ex.disabled) return;
      if (!await dialog({ icon: 'i-download', tone: 'green', title: 'Request a copy of your data?', text: 'We will open a request and get back to you through Customer support.', confirm: 'Send request', confirmCls: 'btn-green' })) return;
      ex.disabled = true;
      try { const r = await api.post('/api/privacy/export'); toast(r.existing ? `You already have an open request: ${r.reference}` : `Request received. Reference ${r.reference}`, 'pos'); }
      catch (e) { toast(e.message, 'neg'); }
      finally { ex.disabled = false; }
    };
  }
});

// ----- help center (public) ---------------------------------------------------------------------
const FAQ = () => [
  ['How much does it cost to send money?', `Sending to another ${brand()} account and between your own accounts is free. InstaPay transfers cost ₱15 and PESONet transfers cost ₱10. You always see the fee before you confirm.`],
  ['What are my transfer limits?', `InstaPay is capped at ₱50,000 per transfer. Standard daily limits are ₱500,000 for ${brand()} transfers, ₱100,000 for InstaPay and ₱1,000,000 for PESONet. You can lower any limit in Profile → Transaction limits.`],
  ['When does a PESONet transfer arrive?', 'PESONet is processed in batches on banking days. Transfers made before the daily cut-off are usually credited the same banking day; later ones, or those made on weekends and holidays, arrive the next banking day. Use InstaPay for real-time transfers.'],
  ['How do I freeze my card?', 'Go to Cards, choose your card and tap Freeze. Payments are declined until you unfreeze it, and you can unfreeze it any time in the app.'],
  ['I lost my card. What should I do?', 'Freeze the card right away in Cards, then choose Replace card and select lost or stolen. The old card is blocked for good and a new one is issued.'],
  ['A transfer failed. Where is my money?', 'If a transfer fails or is cancelled, the amount on hold is released back to your available balance, usually right away. If money left your account and did not arrive, report it from the transaction details screen.'],
  ['How do I report fraud or a transaction I did not make?', 'Freeze your card, change your password, then open the transaction and tap Report a problem, or send a request in Customer support under unauthorized transaction. Never share your PIN or verification codes with anyone.'],
  ['Where can I get my statements?', 'Open Accounts, choose an account and tap Statements. You can download each month as CSV or as a printable PDF for the last 12 months.'],
  ['How much interest does savings earn?', 'Savings and goal accounts earn 3.25% a year, computed daily and credited to the account. A 20% final withholding tax on interest is deducted, as required by Philippine tax rules.'],
  ['Why is part of my balance on hold?', 'Pending payments, such as PESONet transfers or payments under review, hold the amount until they finish. Your available balance is your current balance minus amounts on hold.']
];
route('/help', {
  auth: 'public',
  title: 'Help center',
  render() {
    const signed = !!tokens.get();
    const faq = FAQ();
    return `${topbar('Help center')}
      ${il('ml-ai', 'width:170px;height:128px;margin:0 auto')}
      <div style="font-size:17px;font-weight:500;text-align:center;margin-top:6px">How can we help?</div>
      ${sec('Frequently asked questions')}
      <div class="group-list">${faq.map(([q, a], i) => `<div${i < faq.length - 1 ? ' style="border-bottom:1px solid var(--line)"' : ''}>
        <button class="setting" style="width:100%;text-align:left;color:inherit;cursor:pointer;border-bottom:0" aria-expanded="false" aria-controls="faq${i}" data-faq="${i}"><div style="flex:1;min-width:0" class="t">${esc(q)}</div><span style="display:grid;transition:transform .2s">${icon('i-chev-down', 'ic ic-sm faint')}</span></button>
        <div id="faq${i}" hidden class="muted" style="font-size:12.5px;padding:0 12px 14px">${esc(a)}</div></div>`).join('')}</div>
      ${sec('Contact us')}
      <div class="group-list">
        ${signed ? linkRow('/support/new', 'i-mail', 'lime', 'Send a request in the app', 'We reply in Customer support') + linkRow('/support', 'i-receipt', '', 'My requests', 'Track your open requests') : linkRow('/login', 'i-user', 'lime', 'Sign in to contact support', 'Requests are linked to your account')}
        <div class="setting"><span class="tile">${icon('i-phone')}</span><div style="flex:1;min-width:0"><div class="t">Hotline (placeholder)</div><div class="s">Sandbox: no real hotline is connected yet</div></div><span class="tag tag-warn">Sandbox</span></div>
      </div>
      <p class="faint" style="font-size:11px;text-align:center;margin-top:14px">${esc(brand())} staff will never ask for your password, PIN or verification codes.</p>`;
  },
  mount(ctx) {
    ctx.el.addEventListener('click', e => {
      const b = e.target.closest('[data-faq]'); if (!b) return;
      const p = $('#faq' + b.dataset.faq, ctx.el), open = p.hidden;
      p.hidden = !open; b.setAttribute('aria-expanded', open);
      b.lastElementChild.style.transform = open ? 'rotate(180deg)' : '';
    });
  }
});

// ----- support ---------------------------------------------------------------------------------------
const CATS = { general: 'General question', dispute: 'Dispute a transaction', unauthorized: "Transaction I didn't make", card: 'Card issue', technical: 'App or technical issue', limit_increase: 'Limit increase', account_closure: 'Account closure' };
const CAT_ICON = { general: ['i-help', ''], dispute: ['i-receipt', 'amber'], unauthorized: ['i-alert', 'soft-red red'], card: ['i-card', 'orange'], technical: ['i-settings', 'blue'], limit_increase: ['i-trend-up', 'lime'], account_closure: ['i-bank', 'red'] };
const TK_STATUS = { open: ['Open', 'tag-warn'], in_progress: ['In progress', 'tag-info'], resolved: ['Resolved', 'tag-pos'], closed: ['Closed', 'tag-neu'] };
route('/support', {
  title: 'Customer support',
  async render(ctx) {
    const tickets = await api.get('/api/support/tickets');
    ctx.tickets = tickets;
    return `${topbar('Customer support', { right: `<button class="ib" aria-label="Help center" data-go="/help">${icon('i-help')}</button>` })}
      <button class="btn btn-lime btn-block btn-lg" data-go="/support/new">${icon('i-plus', 'ic ic-sm')}New request</button>
      ${sec('Your requests')}
      ${tickets.length ? `<div class="list">${tickets.map(t => {
        const [ic, tile] = CAT_ICON[t.category] || CAT_ICON.general;
        const s = TK_STATUS[t.status] || [t.status, 'tag-neu'];
        return `<div class="txn" role="button" tabindex="0" data-ticket="${esc(t.id)}"><span class="tile ${tile}">${icon(ic)}</span><div class="txn-main"><div class="txn-name">${esc(t.subject)}</div><div class="txn-meta num">${esc(t.reference)}<i></i>${meta(t.createdAt).split('<i></i>')[1]}</div></div><span class="tag ${s[1]}">${s[0]}</span></div>`;
      }).join('')}</div>` : emptyState({ il: 'ml-no-alerts', title: 'No requests yet', text: 'Questions and reports you send us will show here.' })}`;
  },
  mount(ctx) {
    const open = id => {
      const t = ctx.tickets.find(x => x.id === id); if (!t) return;
      const s = TK_STATUS[t.status] || [t.status, 'tag-neu'];
      const sh = sheet(`<div class="row"><span style="font-size:16px;font-weight:500;flex:1;min-width:0">${esc(t.subject)}</span><span class="tag ${s[1]}">${s[0]}</span></div>
        <div style="margin-top:8px">
          ${kv('Reference', `<span class="row gap-6"><span class="num">${esc(t.reference)}</span><button class="ib ib-xs ib-plain" id="tkCopy" aria-label="Copy reference">${icon('i-copy')}</button></span>`)}
          ${kv('Topic', esc(CATS[t.category] || t.category))}
          ${kv('Sent', `<span class="num">${meta(t.createdAt).replace('<i></i>', ' · ')}</span>`)}
          ${kv('Last update', `<span class="num">${meta(t.updatedAt).replace('<i></i>', ' · ')}</span>`, !t.resolution)}
          ${t.resolution ? kv('Resolution', esc(t.resolution), true) : ''}
        </div>
        ${t.status === 'open' || t.status === 'in_progress' ? '<p class="faint" style="font-size:12px;margin-top:10px">Our team is working on it. We will notify you when there is an update.</p>' : ''}
        <div class="stack gap-8" style="margin-top:14px">${t.transactionId ? `<button class="btn btn-dark btn-block" data-go="/tx/${esc(t.transactionId)}">View transaction</button>` : ''}<button class="btn btn-ghost btn-block" id="tkClose">Close</button></div>`);
      $('#tkCopy', sh.el).onclick = () => copy(t.reference, 'Reference copied');
      $('#tkClose', sh.el).onclick = () => sh.close();
    };
    ctx.el.addEventListener('click', e => { const r = e.target.closest('[data-ticket]'); if (r) open(r.dataset.ticket); });
    ctx.el.addEventListener('keydown', e => { const r = e.target.closest('[data-ticket]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(r.dataset.ticket); } });
  }
});

const NEW_CATS = ['general', 'dispute', 'unauthorized', 'card', 'technical', 'limit_increase'];
route('/support/new', {
  title: 'New request',
  async render(ctx) {
    const tx = ctx.query.tx ? await api.get('/api/transactions/' + encodeURIComponent(ctx.query.tx)) : null;
    ctx.tx = tx;
    const cat = NEW_CATS.includes(ctx.query.category) ? ctx.query.category : tx ? 'dispute' : 'general';
    const subj = tx ? `Problem with transaction ${tx.reference}` : cat === 'limit_increase' ? 'Request for a higher transaction limit' : '';
    return `${topbar('New request')}
      ${tx ? `${sec('About this transaction')}<div class="list">${txRow(tx)}</div>` : ''}
      <form id="tkForm" class="stack gap-12" style="margin-top:${tx ? 14 : 0}px" novalidate>
        <label class="field"><span class="field-label">Topic</span><select class="input" name="category">${NEW_CATS.map(c => `<option value="${c}"${c === cat ? ' selected' : ''}>${esc(CATS[c])}</option>`).join('')}</select></label>
        <div class="alert neg" id="unauthAlert"${cat === 'unauthorized' ? '' : ' hidden'}>${icon('i-alert')}<div><div class="alert-title">Protect your account now</div>Freeze your card in <a href="#/cards" data-go="/cards">Cards</a> and change your password. We will never ask for your PIN or codes.</div></div>
        <label class="field"><span class="field-label">Subject</span><input class="input" name="subject" maxlength="80" value="${esc(subj)}" placeholder="A short summary" required></label>
        <label class="field"><span class="field-label">Message</span><textarea class="input" name="message" maxlength="1000" rows="5" placeholder="Tell us what happened, with dates and amounts if you can." required></textarea><span class="field-help" id="msgCount">At least 10 characters · 0/1000</span></label>
        <button class="btn btn-green btn-block btn-lg" style="margin-top:6px">Send request</button>
      </form>`;
  },
  mount(ctx) {
    const f = $('#tkForm', ctx.el); if (!f) return;
    const count = $('#msgCount', ctx.el);
    f.category.onchange = () => { $('#unauthAlert', ctx.el).hidden = f.category.value !== 'unauthorized'; };
    f.message.addEventListener('input', () => { count.textContent = `At least 10 characters · ${f.message.value.length}/1000`; count.dataset.orig = count.textContent; });
    f.onsubmit = async e => {
      e.preventDefault(); clearErrors(f);
      const subject = f.subject.value.trim(), message = f.message.value.trim();
      if (subject.length < 3) return fieldError(f.subject, 'Add a short subject (at least 3 characters).');
      if (message.length < 10) return fieldError(f.message, 'Tell us a bit more (at least 10 characters).');
      const btn = $('button.btn-green', f); busy(btn, true, 'Sending');
      try {
        const r = await api.post('/api/support/tickets', { category: f.category.value, subject, message, transactionId: ctx.tx?.id || undefined });
        ctx.el.innerHTML = `${topbar('Request sent')}<div style="margin-top:20px">${emptyState({ il: 'ml-success', title: 'We got your request', text: `Your reference is ${r.reference}. We will update you in Customer support and by notification.` })}</div>
          <div class="stack gap-8" style="margin-top:18px"><button class="btn btn-dark btn-block" id="cpRef">${icon('i-copy', 'ic ic-sm')}Copy reference</button><button class="btn btn-green btn-block btn-lg" id="doneTk">Done</button></div>`;
        $('#cpRef', ctx.el).onclick = () => copy(r.reference, 'Reference copied');
        $('#doneTk', ctx.el).onclick = () => go('/support', { replace: true });
      } catch (err) {
        busy(btn, false);
        if (err.code === 'category') fieldError(f.category, err.message);
        else if (err.code === 'message') fieldError(f.message, err.message);
        else toast(err.message, 'neg');
      }
    };
  }
});

// ----- legal documents (public) ----------------------------------------------------------------------
const doc = (title, updated, sections) => `${topbar(title)}${sandboxNote()}
  <div class="faint" style="font-size:11px">Last updated ${esc(updated)}</div>
  ${sections.map(([h, ps]) => `<div class="m-sec"><h4>${esc(h)}</h4></div>${ps.map(p => `<p class="muted" style="font-size:12.5px;line-height:1.6;margin-top:6px">${esc(p)}</p>`).join('')}`).join('')}
  <p class="faint" style="font-size:11px;margin-top:22px;text-align:center">Questions? <a href="#/help" data-go="/help">Visit the Help center</a>.</p>`;
route('/legal/terms', {
  auth: 'public',
  title: 'Terms and conditions',
  render: () => doc('Terms and conditions', 'November 2026', [
    ['About these terms', [`These terms describe how the ${brand()} mobile banking app works in this sandbox (test) environment. Money, accounts, cards and transfers here are simulated and have no real value.`,
      `${brand()} does not claim to be a bank licensed or supervised by the Bangko Sentral ng Pilipinas (BSP), and nothing in this app is covered by PDIC deposit insurance. Regulatory approvals would be obtained and stated here before any real launch.`]],
    ['Your account', ['You must be at least 18 years old and give true, complete information, including a valid government ID, to open an account.',
      'Keep your password, banking PIN and verification codes secret. You are responsible for activity done with them until you tell us they may be compromised.']],
    ['Payments and transfers', ['Check the recipient, amount and fee before you confirm. Transfers to other banks through InstaPay or PESONet follow those networks’ rules and schedules.',
      'We may hold, review or decline a payment to protect you or to meet legal obligations, for example when it looks unusual or exceeds your limits.',
      'Fees and limits are shown in the app before you confirm and may change with notice.']],
    ['Cards', ['Freeze your card in the app if it is lost, stolen or used without your permission, and report it to us right away.']],
    ['Disputes and errors', ['Report a problem with a transaction from its details screen or through Customer support as soon as you notice it. We will investigate and tell you the outcome.']],
    ['Closing your account', ['You can request to close an account in the app. Pending transactions must finish first, and any remaining balance is returned to an account you choose.']],
    ['Changes to these terms', ['We will tell you about important changes in the app before they take effect.']]
  ])
});
route('/legal/privacy', {
  auth: 'public',
  title: 'Privacy policy',
  render: () => doc('Privacy policy', 'November 2026', [
    ['Our commitment', [`${brand()} processes personal data in line with the principles of the Data Privacy Act of 2012 (Republic Act No. 10173) and its implementing rules: transparency, legitimate purpose and proportionality. This sandbox draft has not yet been reviewed by a Data Protection Officer or the National Privacy Commission.`]],
    ['Data we collect', ['Identity data: name, birth date, nationality, government ID details and a selfie for verification.',
      'Contact and profile data: mobile number, email, address, employment and income range.',
      'Account and transaction data: balances, payments, recipients and statements.',
      'Device and security data: device name and identifier, IP address, sign-in history and security events.']],
    ['How we use it', ['To open and run your account, process payments, verify your identity, prevent fraud and misuse, meet anti-money laundering and other legal obligations, provide support and send service messages.',
      'We send marketing only with your consent, which you can withdraw any time in Privacy settings.']],
    ['Sharing', ['We share data only as needed with payment networks, identity verification and messaging providers acting on our instructions, and with authorities when the law requires it. We do not sell personal data.']],
    ['Retention', ['We keep account and transaction records for as long as the law requires after your account closes (commonly at least five years for financial records), then delete or anonymize them.']],
    ['Security', ['We protect data with encryption, access controls, step-up authentication for sensitive actions and audit logs.']],
    ['Your rights', ['You have the right to be informed, to access, to correct, to object, to erasure or blocking, to data portability and to claim damages, and you may file a complaint with the National Privacy Commission.',
      'To exercise these rights, use Profile → Privacy or contact Customer support.']]
  ])
});
