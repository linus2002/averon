// Test harness: isolated SQLite file per test file, seeded sandbox data, in-process HTTP calls.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'luxbank-'));
  process.env.DATA_DIR = dir;
  process.env.DB_FILE = join(dir, 'test.sqlite');
  process.env.APP_MODE = 'sandbox';       // the mode is never guessed (audit P1)
  process.env.RATE_LIMIT_SCALE = '100'; // many logins from one test client
  const { boot, handle } = await import('../server/index.js');
  boot({ listen: false, jobs: false });
  const { createServer } = await import('node:http');
  const server = createServer(handle);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, { token, idem } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(idem ? { 'idempotency-key': idem } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const login = async (identifier = '09171234567', password = 'Sandbox1234', deviceId = 'test-device-' + Math.random().toString(36).slice(2, 12).padEnd(10, '0')) => {
    const r = await call('POST', '/api/auth/login', { identifier, password, deviceId, deviceName: 'Test' });
    if (!r.body.otpRequired) return r.body.accessToken;
    const v = await call('POST', '/api/auth/login/verify-device', { challengeId: r.body.challengeId, code: r.body.sandboxCode, deviceId, deviceName: 'Test' });
    return v.body.accessToken;
  };
  return { base, call, login, close: () => server.close(), db: await import('../server/db/index.js') };
}
export const key = () => 'test-' + Math.random().toString(36).slice(2) + Date.now();
