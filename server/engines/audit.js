// Audit trail: append-only (enforced by DB trigger). Sensitive fields are scrubbed before
// they can reach the log so PINs, passwords, OTPs and card data are never recorded.
import { insert } from '../db/index.js';
import { id, now } from '../lib/util.js';

const SENSITIVE = /pin|password|otp|code|cvv|pan|token|secret|card_number|id_number/i;
export function scrub(v, depth = 0) {
  if (depth > 4 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SENSITIVE.test(k) ? '[redacted]' : scrub(x, depth + 1)]));
}

export function audit(actorType, actorId, action, { targetType = null, targetId = null, ip = null, details = null } = {}) {
  insert('audit_logs', {
    id: id('al_'), actor_type: actorType, actor_id: actorId, action,
    target_type: targetType, target_id: targetId, ip,
    details: details ? JSON.stringify(scrub(details)) : null, created_at: now()
  });
}

/** Structured application log. Never pass secrets; the scrubber is applied anyway. */
export function log(level, msg, meta) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(meta ? scrub(meta) : {}) });
  (level === 'error' ? console.error : console.log)(line);
}
