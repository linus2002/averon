// API client: bearer tokens (session storage; native builds use Keychain / Keystore),
// silent refresh-token rotation, idempotency keys, offline detection, uniform errors.
// Paths are relative to the bank's server: apiBase() is '' on the web (same origin) and the saved
// server address in the Android app (server.js).
import { apiBase } from './server.js';
export class ApiError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
const store = {
  get tokens() { try { return JSON.parse(sessionStorage.getItem('lux.tok')) || null; } catch { return null; } },
  set tokens(v) { try { v ? sessionStorage.setItem('lux.tok', JSON.stringify(v)) : sessionStorage.removeItem('lux.tok'); } catch {} }
};
export const tokens = {
  get: () => store.tokens,
  set: t => { store.tokens = t ? { accessToken: t.accessToken, refreshToken: t.refreshToken } : null; },
  clear: () => { store.tokens = null; }
};
// Random per-install id ("web-" + UUID, 40 chars; the server accepts 16-80 of [A-Za-z0-9_-]). If
// storage is blocked, a random id for this page load is used: never a shared constant, which every
// such browser would present as the same "trusted device".
let ephemeralDevice = null;
export function deviceId() {
  try {
    let d = localStorage.getItem('lux.device');
    if (!d || !/^[\w-]{16,80}$/.test(d)) { d = 'web-' + crypto.randomUUID(); localStorage.setItem('lux.device', d); }
    return d;
  } catch { return (ephemeralDevice ??= 'web-' + crypto.randomUUID()); }
}
export function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android phone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Browser';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'browser';
  return `${br} on ${os}`;
}
export const newKey = (p = 'k') => `${p}-${crypto.randomUUID()}`;

let onAuthLost = () => {};
export const setAuthLostHandler = fn => { onAuthLost = fn; };
let refreshing = null;

async function refresh() {
  const t = tokens.get();
  if (!t?.refreshToken) return false;
  refreshing ??= fetch(apiBase() + '/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: t.refreshToken }) })
    .then(async r => { if (!r.ok) return false; tokens.set(await r.json()); return true; })
    .catch(() => false).finally(() => setTimeout(() => { refreshing = null; }, 0));
  return refreshing;
}

export async function request(method, path, body, { idem, auth = true, retry = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  const t = tokens.get();
  if (auth && t) headers.authorization = 'Bearer ' + t.accessToken;
  if (idem) headers['idempotency-key'] = idem;
  let res;
  try {
    res = await fetch(apiBase() + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'offline', navigator.onLine ? 'We could not reach the bank. Check your connection and try again.' : 'You are offline. Reconnect to continue.');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.ok) return data;
  const err = data?.error || { code: 'server_error', message: 'Something went wrong. Please try again.' };
  if (res.status === 401 && auth && ['session_expired', 'unauthenticated'].includes(err.code) && retry && await refresh())
    return request(method, path, body, { idem, auth, retry: false });
  if (res.status === 401 && ['session_expired', 'session_revoked', 'unauthenticated'].includes(err.code)) onAuthLost(err.code);
  const { code, message, ...extra } = err;
  throw new ApiError(res.status, code, message, extra);
}
export const api = {
  get: (p, o) => request('GET', p, undefined, o),
  post: (p, b = {}, o) => request('POST', p, b, o),
  put: (p, b = {}, o) => request('PUT', p, b, o),
  patch: (p, b = {}, o) => request('PATCH', p, b, o),
  del: (p, o) => request('DELETE', p, undefined, o)
};
