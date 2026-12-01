// Notification engine: in-app inbox plus push / email / SMS dispatch through adapters,
// filtered by the customer's preferences. Security alerts are always delivered.
import { one, all, insert, run } from '../db/index.js';
import { id, now } from '../lib/util.js';
import { messaging } from '../adapters/sandbox.js';

const PREF_FOR = { transaction: 'transaction_alerts', security: 'security_alerts', reminder: 'reminders', system: 'announcements' };

export function prefs(userId) {
  let p = one('SELECT * FROM notification_prefs WHERE user_id = ?', userId);
  if (!p) { insert('notification_prefs', { user_id: userId }); p = one('SELECT * FROM notification_prefs WHERE user_id = ?', userId); }
  return p;
}

export function notify(userId, kind, title, body, data = null) {
  const p = prefs(userId);
  const force = kind === 'security';
  if (!force && !p[PREF_FOR[kind]]) return null;
  const n = { id: id('nt_'), user_id: userId, kind, title, body, data: data ? JSON.stringify(data) : null, read_at: null, created_at: now() };
  insert('notifications', n);
  const u = one('SELECT email, mobile FROM users WHERE id = ?', userId);
  if (p.push || force) messaging.push(userId, title, body);
  if ((p.email || force) && u) messaging.email(userId, u.email, title, body);
  if (p.sms && u && (force || kind === 'transaction')) messaging.sms(userId, u.mobile, `${title}: ${body}`);
  return n;
}

export const list = (userId, kind) => all(
  `SELECT * FROM notifications WHERE user_id = ? ${kind && kind !== 'all' ? 'AND kind = ?' : ''} ORDER BY created_at DESC LIMIT 200`,
  ...(kind && kind !== 'all' ? [userId, kind] : [userId])
).map(n => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, data: n.data ? JSON.parse(n.data) : null, read: !!n.read_at, createdAt: n.created_at }));

const KINDS = ['transaction', 'security', 'reminder', 'system'];
const byKind = kind => (KINDS.includes(kind) ? ' AND kind = ?' : '');
const kindArg = kind => (KINDS.includes(kind) ? [kind] : []);
/** Unread notifications, all or of one kind (the inbox tab, audit M20). */
export const unreadCount = (userId, kind) => one('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL' + byKind(kind), userId, ...kindArg(kind)).n;
export const markRead = (userId, nid) => run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at IS NULL', now(), userId, nid);
/** Marks all notifications read, or only those of one kind (the selected inbox tab, audit M20). */
export const markAllRead = (userId, kind) => run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL' + byKind(kind), now(), userId, ...kindArg(kind));
