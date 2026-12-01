// Server address. On the web the app talks to the server that served it (same origin): apiBase()
// is '' and nothing in this file changes behaviour. In the Android app (Capacitor) the page is
// bundled in the APK (origin http://localhost), so API calls go to the address saved under
// "Server settings" (localStorage 'averon.server'), or to the build-time default in
// native-config.js (AVERON_SERVER_URL when the APK was built).
import { DEFAULT_SERVER } from './native-config.js';

const KEY = 'averon.server';
/** True inside the Android app. Capacitor injects window.Capacitor into its WebView only. */
export const isNative = () => { try { return !!window.Capacitor?.isNativePlatform?.(); } catch { return false; } };
/** "192.168.1.10:4300" -> "http://192.168.1.10:4300"; anything that is not a plain http(s) server
 *  address (credentials, other schemes, garbage) -> null. Paths are dropped: the API lives at /api. */
export function normalizeServer(input) {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password) return null;
  return u.origin;
}
export const defaultServer = () => normalizeServer(DEFAULT_SERVER) || '';
/** The address the customer saved in the app, or null before the first setup. */
export function savedServer() { try { return normalizeServer(localStorage.getItem(KEY)); } catch { return null; } }
export function saveServer(url) { try { localStorage.setItem(KEY, url); } catch {} }
export const serverAddress = () => savedServer() || defaultServer();
/** Prefix for every request to the bank's server: '' on the web (same origin). */
export const apiBase = () => (isNative() ? serverAddress() : '');

/** GET /api/config on the given server. Resolves with { brandName, version, sandbox } or throws an
 *  Error whose message can be shown as is. */
export async function testServer(url, ms = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let res;
  try { res = await fetch(url + '/api/config', { signal: ctl.signal, cache: 'no-store' }); }
  catch {
    throw new Error(ctl.signal.aborted
      ? `No answer from ${url} within ${Math.round(ms / 1000)} seconds. Check the address, that the server is running and that this phone is on the same Wi-Fi.`
      : `Could not reach ${url}. Check the address, that the server is running (npm run dev) and that this phone is on the same Wi-Fi. On a Windows PC, allow Node.js through the firewall.`);
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data || typeof data.brandName !== 'string') throw new Error(`${url} answered (HTTP ${res.status}), but it is not an Averon server.`);
  return data;
}
