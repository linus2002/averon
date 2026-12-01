// HTTP entry point: request context, routing, error handling, static app, background jobs.
import { createServer } from 'node:http';
import { join } from 'node:path';
import { config, ROOT } from './config.js';
import { open } from './db/index.js';
import { send, readJson, serveStatic, clientIp, applyCors, SECURITY_HEADERS } from './lib/http.js';
import { AppError } from './lib/util.js';
import { ensureSystemAccounts } from './engines/ledger.js';
import { log } from './engines/audit.js';
import { r } from './api/routes.js';
import { admin } from './api/admin.js';
import { start as startJobs } from './jobs.js';
import { seedIfEmpty, bootstrapAdmin } from './seed.js';

const PUBLIC = join(ROOT, 'public');

// Every request is handled inside one try/catch: nothing a client sends (malformed URL, bad
// %-encoding, odd headers) may throw past it, so one bad request can never stop the server.
export async function handle(req, res) {
  const t0 = Date.now();
  let path = '?';
  try {
    const url = new URL(req.url, 'http://localhost');
    path = url.pathname;
    if (!path.startsWith('/api/') && !path.startsWith('/admin/api/')) {
      if (req.method === 'GET' && serveStatic(PUBLIC, req, res)) return;
      if (req.method === 'GET' && !path.includes('.')) { req.url = '/'; if (serveStatic(PUBLIC, req, res)) return; }
      return send(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    }
    // The Android app calls the customer API cross-origin (never the back office): CORS + preflight.
    if (path.startsWith('/api/') && applyCors(req, res, config.allowedOrigins)) return;
    const m = r.match(req.method, path) || admin.match(req.method, path);
    if (!m) return send(res, 404, { error: { code: 'not_found', message: 'Endpoint not found.' } });
    const ctx = { req, res, params: m.params, query: Object.fromEntries(url.searchParams), ip: clientIp(req, config.trustProxy), body: {} };
    ctx.body = await readJson(req);
    let out;
    for (const h of m.handlers) out = await h(ctx);
    if (out && out.__raw !== undefined) {
      // Raw documents (statement CSV / printable HTML): no inline script runs unless the handler gave
      // a per-response nonce for its own script (audit P5).
      const script = out.nonce ? `'nonce-${out.nonce}'` : "'none'";
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': out.type, 'Cache-Control': 'no-store', ...(out.disposition ? { 'Content-Disposition': out.disposition } : {}), 'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src ${script}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      return res.end(out.__raw);
    }
    send(res, 200, out ?? { ok: true });
  } catch (e) {
    if (res.headersSent) { res.destroy(); return; }
    if (e instanceof AppError) return send(res, e.status, { error: { code: e.code, message: e.message, ...(e.extra || {}) } });
    // Never leak internals; log without request bodies (which may contain PINs or passwords).
    log('error', 'unhandled', { path, method: req.method, error: e.message, stack: e.stack?.split('\n').slice(0, 4).join(' | ') });
    send(res, 500, { error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } });
  } finally {
    if (Date.now() - t0 > 1000) log('warn', 'slow request', { path, ms: Date.now() - t0 });
  }
}

export function boot({ listen = true, jobs = true } = {}) {
  open();
  ensureSystemAccounts();
  // Demo customers and staff (published password) exist only in sandbox mode. Production starts
  // with no staff unless ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD create the first one (P1).
  if (config.sandbox) seedIfEmpty(); else bootstrapAdmin();
  if (jobs) startJobs();
  if (!listen) return null;
  // Last-resort net: handle() already catches everything, but a bug there must still cost one
  // request, never the whole server.
  const server = createServer((req, res) => {
    handle(req, res).catch(e => {
      log('error', 'request handler crashed', { error: e?.message });
      try { if (!res.headersSent) send(res, 500, { error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } }); else res.destroy(); } catch {}
    });
  });
  server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {} });
  server.listen(config.port, () => log('info', `${config.brandName} mobile bank (${config.mode}) on http://localhost:${config.port}`));
  return server;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('server/index.js')) boot();
