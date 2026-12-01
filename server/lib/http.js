// Minimal HTTP layer: router with path params, JSON bodies (size-capped), uniform errors,
// security headers, rate limiting and static file serving. No external dependencies.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { AppError } from './util.js';

export class Router {
  constructor() { this.routes = []; }
  add(method, path, ...handlers) {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  put(p, ...h) { this.add('PUT', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  del(p, ...h) { this.add('DELETE', p, ...h); }
  match(method, path) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(path);
      if (m) return { handlers: r.handlers, params: Object.fromEntries(r.keys.map((k, i) => [k, safeDecode(m[i + 1])])) };
    }
    return null;
  }
}

/** decodeURIComponent that never throws: malformed %-encoding becomes a 400, not a crash. */
export function safeDecode(s) {
  try { return decodeURIComponent(s); }
  catch { throw new AppError(400, 'bad_request', 'The address is malformed.'); }
}

export function readJson(req, limit = 2_500_000) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD') return resolve({});
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new AppError(413, 'payload_too_large', 'Request is too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new AppError(400, 'bad_json', 'Malformed JSON body.')); }
    });
    req.on('error', reject);
  });
}

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'"
};

// CORS for the customer API (/api/*), for the Android app whose page origin is http://localhost.
// Only exact origins from config.allowedOrigins (ALLOWED_ORIGINS); never "*", never credentials
// (the app sends bearer tokens, no cookies). Everything else (rate limits, auth, security headers)
// applies to these requests exactly as to same-origin ones.
export const CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE';
export const CORS_HEADERS = 'content-type, authorization, idempotency-key';
/** The request's Origin when it is allowed, else null. */
export function corsOrigin(origin, allowed = []) {
  if (!origin || typeof origin !== 'string') return null;
  const o = origin.trim().toLowerCase();
  return o !== 'null' && allowed.includes(o) ? o : null;
}
/** Sets the CORS headers on an API response (before it is written) and answers an OPTIONS
 *  preflight. Returns true when the request was a preflight and has been answered. */
export function applyCors(req, res, allowed) {
  res.setHeader('Vary', 'Origin');
  const origin = corsOrigin(req.headers?.origin, allowed);
  if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
  if (req.method !== 'OPTIONS') return false;
  if (req.headers?.origin && !origin) {
    send(res, 403, { error: { code: 'origin_not_allowed', message: 'This origin may not call the API.' } });
    return true;
  }
  res.writeHead(204, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', Allow: 'OPTIONS, ' + CORS_METHODS,
    ...(origin ? { 'Access-Control-Allow-Methods': CORS_METHODS, 'Access-Control-Allow-Headers': CORS_HEADERS, 'Access-Control-Max-Age': '600' } : {}) });
  res.end();
  return true;
}

export function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(data);
}

/** The client address used for rate limits and the audit log. With trustProxy (TRUST_PROXY=1, only
 *  behind a proxy that sets X-Forwarded-For itself) the first X-Forwarded-For entry; otherwise the
 *  socket address. Off by default: a client could otherwise pick its own address (audit P4). */
export function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const first = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    if (first && first.length <= 64 && /^[0-9a-fA-F:.]+$/.test(first)) return first;
  }
  return req.socket?.remoteAddress || '';
}

// fixed-window rate limiter keyed by ip+bucket
const windows = new Map();
export function rateLimit(bucket, max, windowMs) {
  max *= Math.max(1, +process.env.RATE_LIMIT_SCALE || 1); // tests only; never set in production
  return ctx => {
    const k = bucket + '|' + (ctx.ip || '') + '|' + (ctx.user?.id || '');
    const t = Date.now();
    let w = windows.get(k);
    if (!w || t - w.start > windowMs) { w = { start: t, n: 0 }; windows.set(k, w); }
    if (++w.n > max) throw new AppError(429, 'rate_limited', 'Too many requests. Please wait a moment and try again.', { retryAfterMs: windowMs - (t - w.start) });
  };
}
setInterval(() => { const t = Date.now(); for (const [k, w] of windows) if (t - w.start > 3600e3) windows.delete(k); }, 600e3).unref();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
export function serveStatic(root, req, res) {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return false; } // malformed: let the caller 404
  if (p.includes('\0')) return false;
  if (p === '/') p = '/index.html';
  if (p === '/admin' || p === '/admin/') p = '/admin.html';
  const base = normalize(root).replace(/[\\/]+$/, '');
  const file = normalize(join(base, p));
  if (file !== base && !file.startsWith(base + sep)) return false; // stay inside root (not a sibling like "public2")
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
  // A read error mid-stream (file removed, locked) must end this response, not crash the process.
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}
