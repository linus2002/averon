// App shell: navigation (hash router + history), screen lifecycle (loading / error / offline
// states), overlays from the kit (sheet, dialog, top banner, toasts), PIN / biometric
// authorization sheet, session idle lock, pull-to-refresh and network recovery.
import { $, $$, icon, esc, toast, il, bnavHtml, statusInner, keypad, loadKitAssets, skRows, NAV } from './kit.js';
import { api, ApiError, tokens, deviceId, deviceName, setAuthLostHandler } from './api.js';
import { isNative, savedServer } from './server.js';

export { api, ApiError, toast };
export const S = { config: { brandName: 'Averon', sandbox: false, idleTimeoutMs: 600000, version: '' }, me: null, flow: {}, cache: {} };

// ----- remembered user (non-secret) & biometric device key --------------------------------
export const remembered = {
  get() { try { return JSON.parse(localStorage.getItem('lux.user')); } catch { return null; } },
  set(u) { try { localStorage.setItem('lux.user', JSON.stringify({ id: u.id, firstName: u.firstName })); } catch {} },
  clear() { try { localStorage.removeItem('lux.user'); } catch {} }
};
// Biometric device key: web stand-in for a Keychain / Keystore key released only after a successful
// Face ID / fingerprint check (see docs/SECURITY.md). The secret the server issues at enrolment is
// imported once as a NON-EXTRACTABLE WebCrypto HMAC key and kept in IndexedDB; the raw secret is
// never stored, and script on the page can use the key to sign but cannot read or copy it out
// (audit H21). Without IndexedDB / WebCrypto, biometrics are simply off on this browser.
const BIO_DB = 'lux-bio', BIO_STORE = 'keys';
const legacyBio = uid => 'lux.bio.' + uid;      // old versions kept the raw secret in localStorage
let bioDb = null;
function openBioDb() {
  return (bioDb ??= new Promise((res, rej) => {
    if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return rej(new Error('unavailable'));
    const r = indexedDB.open(BIO_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(BIO_STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }).catch(e => { bioDb = null; throw e; }));
}
async function bioStore(mode, fn) {
  const db = await openBioDb();
  return new Promise((res, rej) => {
    const t = db.transaction(BIO_STORE, mode), r = fn(t.objectStore(BIO_STORE));
    t.oncomplete = () => res(r?.result); t.onerror = t.onabort = () => rej(t.error);
  });
}
const importBioSecret = s => crypto.subtle.importKey('raw', new TextEncoder().encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
async function bioCryptoKey(uid) {
  if (!uid) return null;
  // One-time migration of a raw secret left by an older version: import it, then delete it.
  let legacy = null;
  try { legacy = localStorage.getItem(legacyBio(uid)); } catch {}
  if (legacy) {
    // The key is imported before the IndexedDB transaction opens: a transaction closes if the code
    // awaits anything else while it is open. If this browser cannot keep it, biometrics go off.
    try { const key = await importBioSecret(legacy); await bioStore('readwrite', s => s.put(key, uid)); } catch {}
    try { localStorage.removeItem(legacyBio(uid)); } catch {}
  }
  try { return (await bioStore('readonly', s => s.get(uid))) || null; } catch { return null; }
}
export const bioKey = {
  /** Is biometric unlock set up on this browser for this user? */
  has: async uid => !!(await bioCryptoKey(uid)),
  /** Enrolment: import the server-issued secret as a non-extractable key. Returns false if this
   *  browser cannot keep it (the caller then turns biometrics back off on the server). */
  async set(uid, secret) {
    try {
      const key = await importBioSecret(secret);
      await bioStore('readwrite', s => s.put(key, uid));
      try { localStorage.removeItem(legacyBio(uid)); } catch {}
      return true;
    } catch { return false; }
  },
  /** HMAC-SHA256 hex over the server challenge (matches server/engines/auth.js biometricVerify). */
  async sign(uid, challenge) {
    const key = await bioCryptoKey(uid);
    if (!key) throw Object.assign(new Error('Biometrics are not set up on this device.'), { code: 'biometric_not_enabled' });
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(challenge));
    return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
  },
  async clear(uid) {
    if (!uid) return;
    try { localStorage.removeItem(legacyBio(uid)); } catch {}
    try { await bioStore('readwrite', s => s.delete(uid)); } catch {}
  }
};

// ----- router -------------------------------------------------------------------------------
const routes = [];
/**
 * def: { nav?: 0..3, auth?: 'active'|'onboarding'|'any'|'public', cls?: 'no-nav ...', render(ctx), mount?(ctx), dock?(ctx),
 *        refreshable?: true (pull-to-refresh / reconnect may re-render it even after input),
 *        back?: string | ctx => string (where the top-bar Back goes, instead of the previous history entry) }
 * ctx.onLeave(fn): runs fn when the screen is left, however it is left (go, back, refresh, lock):
 * stop cameras, intervals and listeners there.
 */
export function route(pattern, def) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ pattern, re, keys, def });
}
const parse = () => {
  const h = location.hash.slice(1) || '/';
  const [path, qs = ''] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs)) };
};
// History index: every app history entry carries { i } (0 = the first entry of this tab). Back
// goes to the previous entry only when there is one inside the app (i > 0); otherwise to the
// screen's parent. The index lives in history.state, so it survives a refresh (audit M1).
let navIdx = 0, pendingRoot = null;
const stateIdx = () => (history.state && Number.isInteger(history.state.i) ? history.state.i : null);
const setIdx = i => { navIdx = i; S.navDepth = i; };
export const go = (path, { replace = false } = {}) => {
  const h = '#' + path;
  if (replace) history.replaceState({ i: navIdx }, '', h);
  else { setIdx(navIdx + 1); history.pushState({ i: navIdx }, '', h); }
  render();
};
/** Ends a finished flow: drops the flow's screens from history and shows `path` as the first
 *  entry, so Back can never walk into a completed transfer / payment (audit L10). */
export function goRoot(path) {
  if (navIdx > 0) {
    pendingRoot = path;
    try { sessionStorage.setItem('lux.root', path); } catch {}
    history.go(-navIdx);
  } else go(path, { replace: true });
}
// Parent screens for Back after a refresh or deep link (no previous entry in the app).
const PARENT = { '/tx': '/activity', '/result': '/home', '/qr/pay': '/qr/scan', '/qr/invalid': '/qr/scan', '/send/review': '/send/amount', '/cash-out/review': '/cash-out', '/bills/review': '/bills', '/savings/interest': '/savings' };
function parentOf(path) {
  if (PARENT[path]) return PARENT[path];
  const segs = path.split('/').filter(Boolean);
  while (segs.length > 1) {
    segs.pop();
    const p = '/' + segs.join('/');
    if (PARENT[p]) return PARENT[p];
    if (routes.some(r => r.re.test(p))) return p;
  }
  return null;
}
export const back = fallback => {
  const d = current?.def;
  if (d?.back) { const t = typeof d.back === 'function' ? d.back(current.ctx) : d.back; if (t) return go(t, { replace: true }); }
  if (navIdx > 0) return history.back();
  go(fallback || parentOf(parse().path) || (tokens.get() ? '/home' : '/welcome'), { replace: true });
};
window.addEventListener('popstate', () => {
  if (pendingRoot !== null) {
    const p = pendingRoot; pendingRoot = null;
    try { sessionStorage.removeItem('lux.root'); } catch {}
    setIdx(0); history.replaceState({ i: 0 }, '', '#' + p);
    return render();
  }
  const i = stateIdx();
  // An entry without an index is a new one made by a plain link (<a href="#/...">): forward.
  if (i === null) { setIdx(navIdx + 1); history.replaceState({ i: navIdx }, '', location.href); }
  else setIdx(i);
  render();
});

// Where a signed-out / locked user was, to return there after unlocking or signing in (audit L1).
let returnTo = null;
const NO_RETURN = /^\/(splash|welcome|login|unlock|forgot|recover|register|onboarding|result|legal)(\/|$)/;
function rememberReturn() {
  const h = location.hash.slice(1), { path } = parse();
  const uid = S.me?.id || remembered.get()?.id;
  if (uid && !NO_RETURN.test(path) && routes.some(r => r.re.test(path))) returnTo = { path: h, uid };
}
/** The screen to open after sign-in / unlock for this user (once), or null. */
export function takeReturn(uid) { const r = returnTo; returnTo = null; return r && r.uid === uid ? r.path : null; }

/** Kit top bar: back circle, centered title, optional right button(s). */
export const topbar = (title, { back: b = true, right = '' } = {}) =>
  `<div class="m-top">${b ? `<button class="ib" data-back aria-label="Back">${icon('i-arrow-left')}</button>` : ''}<span class="m-title">${esc(title)}</span>${right ? `<div class="row gap-8 ml-auto">${right}</div>` : ''}</div>`;

const screenEl = () => $('#screen');
let renderSeq = 0, hops = 0, hopStart = 0, current = null, leaving = [], screenDirty = false;
/** Runs the leave hooks of the screen being left (cameras, timers, listeners). */
function runLeave() {
  const l = leaving; leaving = [];
  for (const f of l) { try { f(); } catch (e) { console.error(e); } }
}
window.addEventListener('pagehide', runLeave);
/** A fresh screen element per navigation, so listeners from the previous screen never leak. */
function freshScreen(cls, nav) {
  const old = screenEl(); const el = old.cloneNode(false); old.replaceWith(el);
  el.className = 'screen ' + cls;
  $('#navHost').innerHTML = nav !== undefined ? bnavHtml(nav) : '';
  $('#dockHost').innerHTML = '';
  return el;
}
const stateHtml = (ic, title, text, buttons) => `${topbar('')}<div class="empty" style="margin-top:40px">${il(ic)}<div class="empty-title">${esc(title)}</div><p class="empty-text">${esc(text)}</p><div class="row gap-8" style="justify-content:center">${buttons}</div></div>`;
const homeBtn = () => `<button class="btn btn-lime btn-sm" data-go="${tokens.get() ? '/home' : '/welcome'}" data-replace>${icon('i-home', 'ic ic-sm')}${tokens.get() ? 'Home' : 'Start'}</button>`;
const reloadBtn = `<button class="btn btn-dark btn-sm" data-reload>${icon('i-refresh', 'ic ic-sm')}Try again</button>`;
let modulesFailed = false;
/** Screens that cannot be built (unknown link, screen code not loaded): a small state with a way
 *  out, never a redirect loop (audit H18, L14). */
function staticState(kind) {
  current = null;
  const el = freshScreen('no-nav');
  const off = !navigator.onLine || modulesFailed;
  el.innerHTML = kind === 'loop' || off
    ? stateHtml(off ? 'ml-offline' : 'ml-error', off ? "You're offline" : "Couldn't open this screen", off ? 'This part of the app has not been saved on this device yet. Reconnect and try again.' : 'Something went wrong while opening this screen.', reloadBtn + homeBtn())
    : stateHtml('ml-no-results', 'Page not found', 'This link does not lead anywhere in the app.', homeBtn());
}
export async function render() {
  const seq = ++renderSeq;
  runLeave();
  closeOverlays(true);
  screenDirty = false;
  // A redirect chain that never settles (missing screen modules, bad state) stops here: more than
  // 8 renders within 1.5 s with none of them painting a screen.
  if (Date.now() - hopStart > 1500) { hopStart = Date.now(); hops = 0; }
  if (++hops > 8) { hops = 0; return staticState('loop'); }
  const { path, query } = parse();
  if (path === '/') return go(tokens.get() ? '/home' : '/splash', { replace: true });
  let m, r;
  for (r of routes) { m = r.re.exec(path); if (m) break; }
  if (!m) { hops = 0; return staticState('missing'); }
  const def = r.def;
  let params;
  try { params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])); } catch { hops = 0; return staticState('missing'); }
  // access control
  const signedIn = !!tokens.get();
  const auth = def.auth || 'active';
  if (auth !== 'public' && !signedIn) { rememberReturn(); return go(remembered.get() ? '/unlock' : '/welcome', { replace: true }); }
  if (auth === 'active' && S.me && S.me.status !== 'active') return go('/onboarding', { replace: true });
  const el = freshScreen(def.cls || (def.nav === undefined ? 'no-nav' : ''), def.nav);
  const ctx = {
    params, query, el, path, refresh: () => render(), setDock: html => { $('#dockHost').innerHTML = html; return $('#dockHost'); },
    onLeave: fn => { if (seq === renderSeq) leaving.push(fn); else fn(); }
  };
  current = { def, ctx, seq };
  el.innerHTML = def.loading ? def.loading(ctx) : `${def.title ? topbar(def.title) : ''}<div class="list" style="margin-top:${def.title ? 4 : 40}px">${skRows(4)}</div>`;
  try {
    const html = await def.render(ctx);
    if (seq !== renderSeq) return;
    hops = 0;
    el.innerHTML = '<div class="ptr" aria-hidden="true"><span class="spinner"></span></div>' + html;
    el.scrollTop = 0;
    el.classList.add('is-entering'); setTimeout(() => el.classList.remove('is-entering'), 320);
    if (def.dock) { const d = def.dock(ctx); if (d) ctx.setDock(d); }
    await def.mount?.(ctx);
    if (seq === renderSeq) {
      (el.querySelector('[autofocus]') || el).focus({ preventScroll: true });
      announce(el.querySelector('.m-title')?.textContent.trim() || def.title || (def.nav !== undefined ? NAV[def.nav]?.[1] : '') || el.querySelector('h1, h2, h3, h4')?.textContent.trim() || '');
    }
  } catch (e) {
    if (seq !== renderSeq) return;
    hops = 0;
    if (e instanceof ApiError && e.status === 401) return;
    console.error(e);
    const off = e.code === 'offline';
    // Every error state has a way back (top-bar Back) and a way home (audit L4).
    el.innerHTML = `${topbar(def.title || '')}<div class="empty" style="margin-top:40px">${il(off ? 'ml-offline' : 'ml-error')}<div class="empty-title">${off ? "You're offline" : "Couldn't load this"}</div><p class="empty-text">${esc(off ? 'Balances may be out of date until you reconnect.' : e.message || 'Something went wrong.')}</p><div class="row gap-8" style="justify-content:center"><button class="btn btn-dark btn-sm" data-retry>${icon('i-refresh', 'ic ic-sm')}Try again</button>${path === '/home' ? '' : homeBtn()}</div></div>`;
  }
}
const TAB_ROOTS = ['/home', '/cards', '/activity', '/profile'];

// global delegation: navigation, back, retry
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g && !g.disabled) {
    e.preventDefault();
    const to = g.dataset.go, here = location.hash.slice(1) || '/';
    // Tapping the tab / link you are already on adds no history entry (audit L11).
    if (to === here) { if (g.hasAttribute('data-tab')) screenEl().scrollTo({ top: 0, behavior: 'smooth' }); return; }
    // Switching between bottom-nav tabs replaces the tab entry instead of stacking tabs.
    const replace = g.hasAttribute('data-replace') || (g.hasAttribute('data-tab') && TAB_ROOTS.includes(parse().path));
    go(to, { replace });
    return;
  }
  if (e.target.closest('[data-back]')) { e.preventDefault(); back(); return; }
  if (e.target.closest('[data-reload]')) { location.reload(); return; }
  if (e.target.closest('[data-retry]')) render();
  if (e.target.closest('[data-close]')) closeOverlays();
  const c = e.target.closest('[data-copy-text]'); if (c) import('./kit.js').then(k => k.copy(c.dataset.copyText, 'Copied'));
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-go]')) { e.preventDefault(); e.target.click(); }
  if (e.key === 'Escape') closeOverlays();
});

// ----- screen reader announcements -------------------------------------------------------------
// The screen itself is not a live region (that read out every re-render); each new screen's title
// is announced once here instead. Toasts and the top banner have their own status regions (L39).
export function announce(text) {
  const a = $('#announce');
  if (!a || !text) return;
  a.textContent = '';
  setTimeout(() => { a.textContent = text; }, 60);
}

// ----- overlays (kit sheet / dialog / m-toast) ---------------------------------------------------
// Accessibility (audit L39): an open sheet / dialog takes the focus, keeps Tab inside it and makes the
// screen behind it inert; when it closes, focus goes back to what opened it. Closed overlays are
// inert and hidden from assistive tech.
let sheetClose = null, dialogResolve = null, overlayOpen = null, returnFocus = null;
const BEHIND = ['#screen', '#dockHost', '#navHost'];
const focusables = root => $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', root).filter(x => !x.disabled && !x.closest('[hidden], [inert]') && x.offsetParent !== null);
function showOverlay(el, labelEl) {
  if (!returnFocus || !returnFocus.isConnected) returnFocus = document.activeElement;
  overlayOpen = el;
  el.removeAttribute('inert'); el.setAttribute('aria-hidden', 'false');
  if (labelEl) { labelEl.id ||= el.id + 'Title'; el.setAttribute('aria-labelledby', labelEl.id); } else el.removeAttribute('aria-labelledby');
  BEHIND.forEach(s => $(s)?.setAttribute('inert', ''));
}
function hideOverlays() {
  for (const el of [$('#sheet'), $('#dialog')]) { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); }
  BEHIND.forEach(s => $(s)?.removeAttribute('inert'));
  const was = overlayOpen, back = returnFocus;
  overlayOpen = null; returnFocus = null;
  if (was && back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
}
export function closeOverlays(silent = false) {
  $('#sheet').classList.remove('is-open'); $('#dialog').classList.remove('is-open'); $('#scrim').classList.remove('is-open');
  hideOverlays();
  if (sheetClose) { const f = sheetClose; sheetClose = null; f(silent); }
  if (dialogResolve) { const f = dialogResolve; dialogResolve = null; f(false); }
}
$('#scrim').addEventListener('click', () => closeOverlays());
// Tab and Shift+Tab cycle inside the open sheet / dialog.
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || !overlayOpen) return;
  const items = focusables(overlayOpen);
  if (!items.length) { e.preventDefault(); overlayOpen.focus(); return; }
  const first = items[0], last = items[items.length - 1];
  if (!overlayOpen.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && (document.activeElement === first || document.activeElement === overlayOpen)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
/** The sheet's title for aria-labelledby: a heading, [data-sheet-title], or its first line of text. */
function sheetTitle(body) {
  const h = $('[data-sheet-title], h1, h2, h3, h4, .sheet-title', body);
  if (h) return h;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() && !n.parentElement.closest('button, svg, label, .keypad') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
  return walker.nextNode()?.parentElement || null;
}
/** Opens the kit bottom sheet. Returns { el, close }. */
export function sheet(html, { onClose } = {}) {
  closeOverlays(true);
  // A fresh body element on every open: handlers a previous sheet set on it (onclick, onchange,
  // addEventListener...) can never fire in this one (audit C9).
  const old = $('#sheetBody'), body = old.cloneNode(false);
  old.replaceWith(body);
  body.innerHTML = html;
  $('#scrim').classList.add('is-open'); $('#sheet').classList.add('is-open');
  showOverlay($('#sheet'), sheetTitle(body));
  // Focus moves into the sheet: its autofocus field, else the first control, else the sheet itself.
  const target = $('[autofocus]', body) || focusables(body)[0] || $('#sheet');
  requestAnimationFrame(() => { if (overlayOpen === $('#sheet') && !$('#sheet').contains(document.activeElement)) target.focus({ preventScroll: true }); });
  sheetClose = silent => onClose?.(silent);
  return { el: body, close: () => closeOverlays(true) };
}
/** Kit dialog for confirmations / destructive actions. Resolves true when confirmed. */
export function dialog({ icon: ic = 'i-alert', tone = 'red', title, text = '', confirm = 'Confirm', confirmCls = 'btn-danger', cancel = 'Cancel' }) {
  closeOverlays(true);
  const d = $('#dialog');
  const tile = tone === 'red' ? 'soft-red red' : tone === 'green' ? 'soft-green green' : 'lime';
  d.innerHTML = `<span class="tile ${tile}" style="width:52px;height:52px;border-radius:50%;margin:0 auto">${icon(ic, 'ic ic-lg')}</span>
    <div id="dialogTitle" style="font-size:17px;font-weight:500;margin-top:14px">${esc(title)}</div>${text ? `<p class="muted" id="dialogText" style="font-size:12.5px;margin-top:6px">${esc(text)}</p>` : ''}
    <div class="grid grid-2" style="gap:8px;margin-top:18px"><button class="btn btn-dark" data-d="0">${esc(cancel)}</button><button class="btn ${esc(confirmCls)}" data-d="1">${esc(confirm)}</button></div>`;
  $('#scrim').classList.add('is-open'); d.classList.add('is-open');
  showOverlay(d, $('#dialogTitle', d));
  if (text) d.setAttribute('aria-describedby', 'dialogText'); else d.removeAttribute('aria-describedby');
  return new Promise(res => {
    dialogResolve = res;
    d.onclick = e => { const b = e.target.closest('[data-d]'); if (!b) return; dialogResolve = null; d.classList.remove('is-open'); $('#scrim').classList.remove('is-open'); hideOverlays(); res(b.dataset.d === '1'); };
    // A destructive confirmation starts on Cancel, so Enter / Space can never confirm it by accident (L39).
    $(/\bbtn-danger\b/.test(confirmCls) ? '[data-d="0"]' : '[data-d="1"]', d).focus();
  });
}
/** Kit top banner (m-toast) for incoming money / system events. */
export function banner(title, sub = '', tile = 'soft-green green', ic = 'i-check') {
  const b = $('#banner');
  b.innerHTML = `<span class="tile ${tile}" style="width:32px;height:32px">${icon(ic, 'ic ic-sm')}</span><div style="flex:1"><div style="font-weight:500">${esc(title)}</div>${sub ? `<div class="faint" style="font-size:11px">${esc(sub)}</div>` : ''}</div><span class="faint" style="font-size:10px">now</span>`;
  b.classList.add('is-open'); clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove('is-open'), 3200);
}

// ----- PIN / biometric authorization sheet (step-up for sensitive actions) ----------------------
/**
 * Shows the kit PIN dots + keypad in a bottom sheet and calls submit(auth) with {pin} or
 * {biometric:{challenge,signature}}. Wrong PIN shakes and lets the user retry; other errors
 * close the sheet and are re-thrown. Resolves with submit's result, or null if dismissed.
 */
export async function authorize({ title = 'Enter your PIN', subtitle = 'Confirm with your 6-digit banking PIN', processing = 'Processing' } = {}, submit) {
  const uid = S.me?.id;
  const hasBio = !!uid && await bioKey.has(uid);
  return new Promise((resolve, reject) => {
    // busy: a request is in flight. taps: the pad accepts input. Taps are refused from the moment the
    // 6th digit is entered until a wrong-PIN reply comes back, so one PIN is never sent twice (each
    // send counts toward the PIN lockout; audit H1).
    let pin = '', busy = false, taps = true, closed = false;
    const s = sheet(`<div class="stack" style="align-items:center;text-align:center">
        <div style="font-size:16px;font-weight:500">${esc(title)}</div><div class="faint" style="font-size:12px;margin-top:4px">${esc(subtitle)}</div>
        <div class="pin-dots" id="authDots" style="margin-top:20px"><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <div class="faint" id="authMsg" style="font-size:11px;min-height:16px;margin-top:10px" aria-live="assertive"></div></div>
      <div class="keypad" id="authPad" style="margin-top:8px"></div>
      <div id="authBusy" hidden class="stack" style="align-items:center;text-align:center;padding:10px 0 6px">${il('ml-loading', 'width:160px;height:120px')}<div style="font-size:14px;font-weight:500;margin-top:4px">${esc(processing)}</div><div class="faint" style="font-size:11px">Please keep the app open</div></div>
      <button class="btn btn-ghost btn-block" id="authCancel" style="margin-top:6px">Cancel</button>`, { onClose: () => { closed = true; if (!busy) resolve(null); } });
    const dots = $$('#authDots i', s.el), msg = $('#authMsg', s.el);
    const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
    const run = async auth => {
      if (closed) return;                         // dismissed during the short pause before sending
      busy = true; $('#authPad', s.el).hidden = true; $('#authCancel', s.el).hidden = true; $('#authDots', s.el).parentElement.hidden = true; $('#authBusy', s.el).hidden = false;
      try { const out = await submit(auth); resolve(out); busy = false; s.close(); }
      catch (e) {
        busy = false;
        if (e.code === 'wrong_pin' || e.code === 'biometric_failed') {
          $('#authPad', s.el).hidden = false; $('#authCancel', s.el).hidden = false; $('#authDots', s.el).parentElement.hidden = false; $('#authBusy', s.el).hidden = true;
          pin = ''; paint(); $('#authDots', s.el).classList.add('shake'); setTimeout(() => $('#authDots', s.el)?.classList.remove('shake'), 400);
          msg.textContent = e.message; msg.style.color = 'var(--red-400)';
          taps = true;
        } else { reject(e); s.close(); }
      }
    };
    keypad($('#authPad', s.el), async k => {
      if (busy || !taps) return;
      if (k === 'del') pin = pin.slice(0, -1);
      else if (k === 'bio') {
        if (!hasBio) { msg.textContent = 'Biometrics are off on this device. Turn them on in Security.'; return; }
        taps = false;
        try {
          const { challenge } = await api.post('/api/auth/biometric/challenge', { userId: uid, deviceId: deviceId() }, { auth: false });
          const ok = await biometricPrompt();
          if (!ok) { taps = true; return; }
          return run({ biometric: { challenge, signature: await bioKey.sign(uid, challenge) } });
        } catch (e) { taps = true; msg.textContent = e.message; return; }
      } else if (pin.length < 6) pin += k;
      paint();
      if (pin.length === 6) {
        // Capture and clear the PIN now; the short pause only lets the 6th dot show.
        const entered = pin; pin = ''; taps = false;
        setTimeout(() => run({ pin: entered }), 120);
      }
    }, { bio: hasBio });
    $('#authCancel', s.el).onclick = () => { s.close(); resolve(null); };
  });
}
/** Simulated platform biometric prompt (web sandbox). Native builds call LocalAuthentication / BiometricPrompt. */
export function biometricPrompt() {
  return new Promise(res => {
    const host = $('#sheetBody');
    const prev = host.innerHTML;
    const wrap = document.createElement('div');
    wrap.className = 'stack'; wrap.style.cssText = 'align-items:center;text-align:center;position:absolute;inset:10px 18px 30px;background:var(--s1)';
    wrap.innerHTML = `<span class="tile lime" style="width:64px;height:64px;border-radius:50%;margin-top:30px">${icon('i-fingerprint', 'ic ic-xl')}</span><div style="font-size:16px;font-weight:500;margin-top:14px">Face ID</div><div class="faint" style="font-size:12px;margin-top:4px">Sandbox: tap to simulate a successful scan</div><button class="btn btn-lime btn-block" style="margin-top:22px" data-b="1">Simulate scan</button><button class="btn btn-ghost btn-block" data-b="0">Use PIN instead</button>`;
    host.appendChild(wrap);
    $('[data-b="1"]', wrap).focus({ preventScroll: true });
    wrap.onclick = e => { const b = e.target.closest('[data-b]'); if (!b) return; wrap.remove(); res(b.dataset.b === '1'); };
    void prev;
  });
}

// ----- session lifecycle -------------------------------------------------------------------------
export async function loadMe() {
  const r = await api.get('/api/me');
  S.me = { ...r.user, profile: r.profile, unread: r.unread };
  remembered.set(S.me);
  return S.me;
}
export function signedIn(t) {
  tokens.set(t);
  S.me = t.user ? { ...t.user } : S.me;
  if (S.me) remembered.set(S.me);
  lastActive = Date.now();
}
/** Drops everything in memory from the signed-in session: half-finished flows (transfer, reset,
 *  QR...), cached data and the profile. Only the remembered id + first name (local storage) stay
 *  for the unlock screen, so nothing leaks to whoever unlocks or signs in next (audit L2). */
function clearSessionState() {
  tokens.clear(); S.me = null; S.cache = {}; S.flow = {};
}
/** Ends the server session too (when there still is one), then clears local state (audit L3). */
function lockNow() {
  if (tokens.get()) api.post('/api/auth/logout').catch(() => {}); // the request reads the token before it is cleared below
  clearSessionState();
}
export async function signOut({ forget = false } = {}) {
  try { await api.post('/api/auth/logout'); } catch {}
  clearSessionState();
  if (forget) { const u = remembered.get(); if (u) bioKey.clear(u.id); remembered.clear(); }
  go(forget ? '/welcome' : remembered.get() ? '/unlock' : '/welcome', { replace: true });
}
setAuthLostHandler(code => {
  if (!tokens.get()) return;
  rememberReturn();
  clearSessionState();
  toast(code === 'session_revoked' ? 'You were signed out. Please sign in again.' : 'Session expired. Unlock to continue.', 'neu');
  go(remembered.get() ? '/unlock' : '/login', { replace: true });
});
let lastActive = Date.now();
['pointerdown', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
setInterval(() => {
  if (tokens.get() && Date.now() - lastActive > (S.config.idleTimeoutMs || 600000) - 15000) {
    rememberReturn();
    lockNow();
    toast('Locked after inactivity', 'neu');
    go(remembered.get() ? '/unlock' : '/welcome', { replace: true });
  }
}, 10000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && tokens.get() && Date.now() - lastActive > (S.config.idleTimeoutMs || 600000)) {
    rememberReturn();
    lockNow();
    go(remembered.get() ? '/unlock' : '/welcome', { replace: true });
  }
});

// Re-rendering the screen (pull-to-refresh, reconnect) must never wipe what the customer is
// typing: only screens that opt in (def.refreshable) or untouched ones are re-rendered, and never
// while a sheet (PIN pad, picker) or dialog is open (audit M9).
['input', 'change'].forEach(ev => document.addEventListener(ev, e => { if (e.target.closest?.('#screen')) screenDirty = true; }, true));
document.addEventListener('click', e => { if (e.target.closest?.('#screen .keypad .key, #screen .chip')) screenDirty = true; }, true);
function canRefresh() {
  if (!current || !tokens.get()) return false;
  if ($('#sheet').classList.contains('is-open') || $('#dialog').classList.contains('is-open')) return false;
  return !!current.def.refreshable || !screenDirty;
}

// network recovery
window.addEventListener('offline', () => banner("You're offline", 'Showing your last known balances', 'soft-red red', 'i-alert'));
window.addEventListener('online', async () => {
  // Screens that could not be loaded while offline need the page itself again.
  if (modulesFailed) { location.reload(); return; }
  if (tokens.get() && !S.me) { try { await loadMe(); } catch {} }
  if (canRefresh()) { banner('Back online', 'Refreshing your data'); render(); }
  else banner('Back online', 'Pull down to refresh when you are done here');
});

// pull-to-refresh on the scrolling screen
(() => {
  let y0 = null, dy = 0;
  const el = () => $('#screen');
  document.addEventListener('touchstart', e => { y0 = e.target.closest('#screen') && el().scrollTop === 0 && canRefresh() ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  document.addEventListener('touchmove', e => { if (y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); const p = $('.ptr', el()); if (p) p.style.height = Math.min(56, dy / 2) + 'px'; }, { passive: true });
  document.addEventListener('touchend', () => { if (y0 === null) return; const p = $('.ptr', el()); if (p) p.style.height = dy > 110 ? '56px' : '0'; if (dy > 110 && canRefresh()) setTimeout(render, 250); y0 = null; dy = 0; });
})();

// Segmented controls (kit .segmented): screens only toggle .is-active. Assistive tech gets the same
// state as aria-pressed (aria-selected for role="tab" buttons), kept in sync by one observer (L39).
function syncSegmented(root) {
  for (const seg of $$('.segmented', root)) {
    if (!seg.hasAttribute('role')) seg.setAttribute('role', 'group');
    for (const b of $$('button', seg)) {
      const on = String(b.classList.contains('is-active'));
      const attr = b.getAttribute('role') === 'tab' ? 'aria-selected' : 'aria-pressed';
      if (b.getAttribute(attr) !== on) b.setAttribute(attr, on);
    }
  }
}
new MutationObserver(muts => {
  if (muts.some(m => m.type === 'childList' ? m.target.id !== 'statusBar' : m.target.closest?.('.segmented'))) syncSegmented($('#phone'));
}).observe($('#phone'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });

// The kit's .phone is overflow:hidden but focus() can still scroll it; keep the frame pinned.
$('#phone').addEventListener('scroll', e => { e.target.scrollTop = 0; e.target.scrollLeft = 0; });

// live clock in the kit status bar
const clock = () => { const d = new Date(); $('#statusBar').innerHTML = statusInner(`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`); };

// ----- boot --------------------------------------------------------------------------------------
export { deviceId, deviceName, tokens };
async function boot() {
  clock(); setInterval(clock, 15000);
  await loadKitAssets();
  // Android app on first launch: ask for the server address before anything talks to a server.
  const firstNative = isNative() && !savedServer();
  if (!firstNative) {
    // In the app the server is on the network, not the page's origin: do not wait forever for it.
    const cfg = api.get('/api/config', { auth: false });
    cfg.catch(() => {}); // a late failure after the timeout below is not an unhandled rejection
    try { S.config = await (isNative() ? Promise.race([cfg, new Promise((_, rej) => setTimeout(rej, 8000))]) : cfg); document.title = `${S.config.brandName} mobile bank`; } catch {}
  }
  // Keep this list in sync with SCREENS in public/sw.js (precached for offline start; a test checks).
  await Promise.all([
    import('./screens/auth.js'), import('./screens/home.js'), import('./screens/transfer.js'), import('./screens/tx.js'),
    import('./screens/cards.js'), import('./screens/savings.js'), import('./screens/bills.js'), import('./screens/qr.js'),
    import('./screens/cash.js'), import('./screens/accounts.js'), import('./screens/activity.js'), import('./screens/notifications.js'),
    import('./screens/profile.js'), import('./screens/deposits.js'), import('./screens/load.js'), import('./screens/requests.js'), import('./screens/rewards.js')
  ].map(p => p.catch(e => { modulesFailed = true; console.error('screen module failed', e); })));
  if (tokens.get()) {
    try { await loadMe(); }
    catch (e) {
      // No network (or the bank is down): keep the session and show the offline state instead of
      // signing out (audit H18). Only a real rejection of the session signs out.
      if (!(e.code === 'offline' || e.status === 0 || e.status >= 500)) tokens.clear();
    }
  }
  // History index of this entry (kept across refreshes); a finished flow that was collapsing to
  // its first entry when the page reloaded lands on its target.
  let root = null;
  try { root = sessionStorage.getItem('lux.root'); sessionStorage.removeItem('lux.root'); } catch {}
  setIdx(root ? 0 : stateIdx() ?? 0);
  const start = firstNative ? '/server?first=1' : root || (!location.hash || location.hash === '#/' ? (tokens.get() ? (!S.me || S.me.status === 'active' ? '/home' : '/onboarding') : '/splash') : null);
  history.replaceState({ i: navIdx }, '', start ? '#' + start : location.href);
  render();
}
boot();
// Installable app + offline shell (public/sw.js). Service workers need HTTPS or localhost.
// Not in the Android app: its files ship inside the APK, and a worker could serve stale code there.
if (!isNative() && 'serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
