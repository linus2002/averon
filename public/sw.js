// Service worker: makes the app installable and lets the app open offline.
// Network first for everything, so new code always shows up; the cache is only a fallback.
// Never caches /api or /admin* responses (nor the back-office script): balances and personal data
// stay off the device and the back office is never served from a phone's cache.
// Bump CACHE whenever this list or the caching rules change (old caches are deleted on activate).
const CACHE = 'averon-shell-v4';
// Every screen module the app imports at start (public/js/app.js boot()). Keep in sync: a test
// (test/banking.test.js "H18") checks that this list matches public/js/screens/*.js.
const SCREENS = ['accounts', 'activity', 'auth', 'bills', 'cards', 'cash', 'deposits', 'home', 'load', 'notifications', 'profile', 'qr', 'requests', 'rewards', 'savings', 'transfer', 'tx'];
const SHELL = [
  '/', '/index.html', '/app.css', '/manifest.webmanifest',
  '/kit/lux.css', '/kit/sprite.svg.html', '/kit/illustrations.json',
  '/js/app.js', '/js/kit.js', '/js/api.js', '/js/server.js', '/js/native-config.js',
  ...SCREENS.map(s => `/js/screens/${s}.js`),
  '/vendor/jsQR.js', '/vendor/qrcode.js',
  '/img/brand/icon.svg', '/img/brand/icon-192.png', '/img/brand/icon-512.png', '/img/onboarding/pay.svg', '/img/onboarding/freedom.svg', '/img/onboarding/card.svg', '/img/onboarding/savings.svg'
];
const NEVER = p => p.startsWith('/api/') || p.startsWith('/admin') || p === '/js/admin.js';

self.addEventListener('install', e => {
  // One file that fails to download must not leave the whole shell uncached.
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (NEVER(url.pathname)) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error())))
  );
});
