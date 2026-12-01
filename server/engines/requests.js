// Money requests & bill splits between customers of the bank.
// - A request asks one customer to pay another; it expires after 7 days.
// - A split divides a total equally (the requester can keep a share) and sends one request each.
// - Paying is a normal on-us transfer (limits, fraud rules, PIN) into the requester's main account.
import { one, all, insert, update, run, tx, json } from '../db/index.js';
import { id, now, bad, notFound, forbidden, str, fmt, normMobile, AppError } from '../lib/util.js';
import { owned, primaryAccount, validAccountNumber, byNumber } from './accounts.js';
import { sendMoney, view as txView } from './transactions.js';
import { notify } from './notifications.js';
import { audit } from './audit.js';

const TTL = 7 * 864e5;
const MIN = 100, MAX = 10_000_000;           // ₱1 to ₱100,000 per request
const MAX_OPEN = 30, MAX_PER_PAYER_DAY = 5;  // anti-spam

const fullName = userId => { const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', userId); return p ? `${p.first_name} ${p.last_name}` : ''; };
const shortName = userId => { const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', userId); return p ? `${p.first_name} ${String(p.last_name || '')[0] || ''}.`.trim() : 'A customer'; };

/** Finds the customer behind a mobile number (09… / +639…) or a 13-digit account number. Only a
 *  main (checking) account number resolves: goal and time-deposit numbers must not reveal who owns
 *  them (audit M30). The routes rate-limit lookups per customer. */
export function resolvePerson(requesterId, who) {
  const w = String(who || '').replace(/[\s-]/g, '');
  let userId = null;
  if (/^\d{13}$/.test(w)) { if (!validAccountNumber(w)) throw bad('invalid_account', 'Check the account number.'); const a = byNumber(w); userId = a && a.status !== 'closed' && a.type === 'checking' ? a.user_id : null; }
  else {
    const m = normMobile(w);
    if (!m) throw bad('invalid_mobile', 'Enter a mobile number (09XX XXX XXXX) or a 13-digit account number.');
    userId = one('SELECT id FROM users WHERE mobile = ?', m)?.id || null;
  }
  const u = userId && one("SELECT id, status FROM users WHERE id = ?", userId);
  if (!u || u.status !== 'active') throw bad('recipient_not_found', 'No customer uses this number. They need an account to pay you.');
  if (u.id === requesterId) throw bad('own_account', 'You cannot request money from yourself.');
  return { userId: u.id, name: shortName(u.id) };
}

/** Expires open requests past their date, except those with a linked payment still being checked:
 *  syncPaid() settles those (paid when it completes; unlinked, then expirable, when it fails). */
export function expireOld() { return run("UPDATE money_requests SET status = 'expired', decided_at = ? WHERE status = 'open' AND expires_at < ? AND transaction_id IS NULL", now(), now()).changes; }

function guardSpam(requesterId, payerId, count = 1) {
  if (one("SELECT COUNT(*) n FROM money_requests WHERE requester_id = ? AND status = 'open'", requesterId).n + count > MAX_OPEN) throw bad('too_many', `You can have up to ${MAX_OPEN} open requests. Cancel some first.`);
  if (one('SELECT COUNT(*) n FROM money_requests WHERE requester_id = ? AND payer_id = ? AND created_at > ?', requesterId, payerId, now() - 864e5).n >= MAX_PER_PAYER_DAY)
    throw bad('too_many_to_person', 'You already sent this person several requests today.');
}
function insertRequest(requester, payer, amountMinor, note, splitId) {
  guardSpam(requester.id, payer.userId);
  const r = { id: id('mr_'), requester_id: requester.id, payer_id: payer.userId, amount_minor: amountMinor, note: note || null, split_id: splitId, status: 'open', transaction_id: null, created_at: now(), decided_at: null, expires_at: now() + TTL };
  insert('money_requests', r);
  notify(payer.userId, 'reminder', `${shortName(requester.id)} requested ${fmt(amountMinor)}`, `${note ? `For: ${note}. ` : ''}Open Request & split to pay or decline. Expires in 7 days.`, { requestId: r.id, link: '/requests?tab=pay' });
  return r;
}
const checkAmount = a => { if (!Number.isSafeInteger(a) || a < MIN) throw bad('amount', 'Request at least ₱1.00.'); if (a > MAX) throw bad('amount', 'You can request up to ₱100,000 at a time.'); };

export function create(user, { who, amountMinor, note }) {
  checkAmount(amountMinor);
  const payer = resolvePerson(user.id, who);
  const r = tx(() => insertRequest(user, payer, amountMinor, str(note, 60), null));
  audit('user', user.id, 'request.created', { targetType: 'money_request', targetId: r.id, details: { amountMinor } });
  return view(r, user.id);
}

/** Equal split. Leftover centavos go to the requester's own share (or the first person if excluded). */
export function split(user, { title, totalMinor, people, includeMe = true }) {
  const t = str(title, 40);
  if (!t) throw bad('title', 'Name the bill, for example "Dinner".');
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 200) throw bad('amount', 'Enter the bill total.');
  const list = [...new Set((people || []).map(p => String(p).replace(/[\s-]/g, '')).filter(Boolean))];
  if (!list.length) throw bad('people', 'Add at least one person to split with.');
  if (list.length > 10) throw bad('people', 'Split with up to 10 people.');
  const payers = list.map(p => resolvePerson(user.id, p));
  if (new Set(payers.map(p => p.userId)).size !== payers.length) throw bad('people', 'The same person is listed twice.');
  const n = payers.length + (includeMe ? 1 : 0);
  const share = Math.floor(totalMinor / n), rest = totalMinor - share * n;
  checkAmount(share);
  if (one("SELECT COUNT(*) n FROM money_requests WHERE requester_id = ? AND status = 'open'", user.id).n + payers.length > MAX_OPEN) throw bad('too_many', `You can have up to ${MAX_OPEN} open requests. Cancel some first.`);
  return tx(() => {
    const s = { id: id('bs_'), user_id: user.id, title: t, total_minor: totalMinor, own_share_minor: includeMe ? share + rest : 0, created_at: now() };
    insert('bill_splits', s);
    const reqs = payers.map((p, i) => insertRequest(user, p, share + (!includeMe && i === 0 ? rest : 0), t, s.id));
    audit('user', user.id, 'split.created', { targetType: 'bill_split', targetId: s.id, details: { totalMinor, people: payers.length } });
    return { id: s.id, title: t, totalMinor, ownShareMinor: s.own_share_minor, requests: reqs.map(r => view(r, user.id)) };
  });
}

export function view(r, viewerId) {
  const incoming = r.payer_id === viewerId;
  const s = r.split_id && one('SELECT title, total_minor FROM bill_splits WHERE id = ?', r.split_id);
  return {
    id: r.id, direction: incoming ? 'incoming' : 'outgoing', person: shortName(incoming ? r.requester_id : r.payer_id),
    amountMinor: r.amount_minor, note: r.note, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, expiresAt: r.expires_at,
    transactionId: r.transaction_id, split: s ? { id: r.split_id, title: s.title, totalMinor: s.total_minor } : null
  };
}

export function list(userId) {
  syncPaid(); expireOld();
  const inc = all('SELECT * FROM money_requests WHERE payer_id = ? ORDER BY status = \'open\' DESC, created_at DESC LIMIT 50', userId).map(r => view(r, userId));
  const out = all('SELECT * FROM money_requests WHERE requester_id = ? ORDER BY created_at DESC LIMIT 100', userId).map(r => view(r, userId));
  const splits = all('SELECT * FROM bill_splits WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', userId).map(s => {
    const rs = all('SELECT * FROM money_requests WHERE split_id = ? ORDER BY created_at', s.id);
    // Each person's request, so the split shows who paid and can remind / cancel per person (audit M22).
    return { id: s.id, title: s.title, totalMinor: s.total_minor, ownShareMinor: s.own_share_minor, createdAt: s.created_at, people: rs.length, paid: rs.filter(r => r.status === 'paid').length,
      collectedMinor: rs.filter(r => r.status === 'paid').reduce((a, r) => a + r.amount_minor, 0), requests: rs.map(r => view(r, userId)) };
  });
  return { incoming: inc, outgoing: out.filter(r => !r.split), splits, openIncoming: inc.filter(r => r.status === 'open').length };
}

function ownedReq(userId, rid, role) {
  syncPaid(); expireOld();
  const r = one('SELECT * FROM money_requests WHERE id = ?', rid);
  if (!r) throw notFound('Request');
  if ((role === 'payer' ? r.payer_id : r.requester_id) !== userId) throw forbidden();
  if (r.status !== 'open') throw bad('not_open', r.status === 'expired' ? 'This request expired.' : `This request is already ${r.status}.`);
  if (r.transaction_id) throw bad('payment_in_review', 'A payment for this request is being checked. It updates once that finishes.');
  return r;
}

export function pay(user, rid, { accountId, idempotencyKey, session }) {
  const prior = idempotencyKey && one('SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', user.id, idempotencyKey);
  if (prior) {
    if ((json(prior.metadata) || {}).moneyRequestId !== rid) throw new AppError(409, 'idempotency_conflict', 'This request key was already used for a different payment.');
    return { ...txView(prior), replayed: true };
  }
  const r = ownedReq(user.id, rid, 'payer');
  const source = owned(user.id, accountId);
  const dest = primaryAccount(r.requester_id);
  if (!dest) throw bad('recipient_closed', 'The requester no longer has an open account.');
  const name = shortName(r.requester_id);
  const t = sendMoney({
    user, session, source, dest, type: 'transfer_p2p', rail: 'lux', category: 'transfer', amountMinor: r.amount_minor,
    counterpartyName: name, screeningName: fullName(r.requester_id), counterpartyKey: dest.account_number, purpose: 'Payment request', note: r.note, idempotencyKey,
    allowDuplicate: true, // each request is a distinct obligation, even for the same amount and person
    metadata: { moneyRequestId: r.id, splitId: r.split_id }
  });
  // Paid only once money actually moved. A payment held for fraud review stays linked to the
  // request (so it cannot be paid twice) and is settled by syncPaid() when it completes.
  update('money_requests', r.id, { transaction_id: t.id });
  if (t.status === 'completed') markPaid(r, user.id, t.id);
  return t;
}
function markPaid(r, payerId, txId) {
  // 'expired' too: requests expired by older versions while their payment was still held.
  if (run("UPDATE money_requests SET status = 'paid', transaction_id = ?, decided_at = ? WHERE id = ? AND status IN ('open','expired')", txId, now(), r.id).changes)
    notify(r.requester_id, 'transaction', `${shortName(payerId)} paid your request`, `${fmt(r.amount_minor)}${r.note ? ` for ${r.note}` : ''} is in your main account.`);
}
/** Settles requests whose held payment finished: completed -> paid, failed / rejected -> open again. */
export function syncPaid() {
  for (const r of all("SELECT mr.*, t.status tx_status FROM money_requests mr JOIN transactions t ON t.id = mr.transaction_id WHERE mr.status IN ('open','expired')")) {
    if (r.tx_status === 'completed') markPaid(r, r.payer_id, r.transaction_id);
    else if (r.status === 'open' && ['failed', 'cancelled', 'reversed'].includes(r.tx_status)) update('money_requests', r.id, { transaction_id: null });
  }
}
export function decline(user, rid) {
  const r = ownedReq(user.id, rid, 'payer');
  update('money_requests', r.id, { status: 'declined', decided_at: now() });
  notify(r.requester_id, 'reminder', 'Request declined', `${shortName(user.id)} declined your request for ${fmt(r.amount_minor)}${r.note ? ` (${r.note})` : ''}.`, { requestId: r.id, link: r.split_id ? '/requests?tab=splits' : '/requests?tab=sent' });
  return view({ ...r, status: 'declined' }, user.id);
}
export function cancel(user, rid) {
  const r = ownedReq(user.id, rid, 'requester');
  update('money_requests', r.id, { status: 'cancelled', decided_at: now() });
  return view({ ...r, status: 'cancelled' }, user.id);
}
export const remind = (user, rid) => {
  const r = ownedReq(user.id, rid, 'requester');
  const k = 'remind-req:' + r.id;
  const last = one('SELECT value FROM meta WHERE key = ?', k);
  if (last && now() - +last.value < 864e5) throw bad('too_soon', 'You can send one reminder a day.');
  run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(now()));
  notify(r.payer_id, 'reminder', `Reminder: ${shortName(user.id)} requested ${fmt(r.amount_minor)}`, `${r.note ? `For: ${r.note}. ` : ''}Open Request & split to pay or decline.`, { requestId: r.id, link: '/requests?tab=pay' });
  return { ok: true };
};
