// QR Ph readiness: EMVCo merchant-presented QR (TLV + CRC16-CCITT) encoder / parser.
// The format follows the EMVCo QRCPS layout used by QR Ph. The GUID below is a sandbox
// identifier; production values come from the QR Ph participant onboarding.
export const SANDBOX_GUID = 'ph.sandbox.lux';

const tlv = (tag, value) => tag + String(value.length).padStart(2, '0') + value;

export function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** kind: 'p2p' (personal) | 'merchant'. amountMinor optional (dynamic QR when present). */
export function encode({ kind, accountRef, name, city = 'Manila', amountMinor, reference, mcc }) {
  const acct = tlv('00', SANDBOX_GUID) + tlv('01', kind === 'merchant' ? 'M' : 'P') + tlv('02', accountRef);
  let s = tlv('00', '01') + tlv('01', amountMinor ? '12' : '11') + tlv('27', acct)
    + tlv('52', mcc || (kind === 'merchant' ? '5812' : '6012')) + tlv('53', '608');
  if (amountMinor) s += tlv('54', (amountMinor / 100).toFixed(2));
  s += tlv('58', 'PH') + tlv('59', String(name).slice(0, 25)) + tlv('60', String(city).slice(0, 15));
  if (reference) s += tlv('62', tlv('05', String(reference).slice(0, 25)));
  s += '6304';
  return s + crc16(s);
}

function readTlv(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    const tag = s.slice(i, i + 2), len = Number(s.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(len) || i + 4 + len > s.length) throw new Error('malformed');
    out[tag] = s.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}

/** Returns { ok, error?, data? }. Never throws. */
export function parse(payload) {
  try {
    const s = String(payload || '').trim();
    if (s.length < 30 || s.length > 512) return { ok: false, error: 'This is not a payment QR code.' };
    if (crc16(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) return { ok: false, error: 'This QR code is damaged or was changed. Ask for a new one.' };
    const t = readTlv(s);
    if (t['00'] !== '01') return { ok: false, error: 'Unsupported QR version.' };
    if (t['53'] !== '608') return { ok: false, error: 'Only peso (PHP) QR payments are supported.' };
    const accTag = ['26', '27', '28'].find(k => t[k]);
    if (!accTag) return { ok: false, error: 'No account information in this QR code.' };
    const a = readTlv(t[accTag]);
    if (a['00'] !== SANDBOX_GUID) return { ok: false, error: 'This QR code belongs to a network that is not connected yet.' };
    const amountMinor = t['54'] ? Math.round(Number(t['54']) * 100) : null;
    const add = t['62'] ? readTlv(t['62']) : {};
    return { ok: true, data: { kind: a['01'] === 'M' ? 'merchant' : 'p2p', accountRef: a['02'], name: t['59'], city: t['60'], mcc: t['52'], amountMinor, reference: add['05'] || null, dynamic: t['01'] === '12' } };
  } catch {
    return { ok: false, error: 'We could not read this QR code.' };
  }
}
