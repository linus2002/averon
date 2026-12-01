// Card management engine: virtual/physical debit cards, encrypted PAN/CVV at rest, secure
// reveal (PIN step-up, never logged), activation, freeze/unfreeze, PIN change, controls,
// replacement, lost/stolen blocking and card authorization (sandbox card network).
import { one, all, insert, update, tx } from '../db/index.js';
import { id, now, encrypt, decrypt, luhnComplete, hashPin, AppError, bad, forbidden, notFound, fmt, startOfDay } from '../lib/util.js';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { notify } from './notifications.js';
import { audit } from './audit.js';
import { sendMoney } from './transactions.js';
import { recordFailure, recentFailures } from './auth.js';
import { config } from '../config.js';

const SANDBOX_BIN = '400011';   // test-range BIN, not issued by any network

export function createCard(userId, accountId, kind, nameOnCard, { active = false } = {}) {
  const pan = luhnComplete(SANDBOX_BIN, 16);
  const d = new Date(); const exp = `${String(d.getMonth() + 1).padStart(2, '0')}/${String((d.getFullYear() + 4) % 100).padStart(2, '0')}`;
  const card = {
    id: id('cd_'), user_id: userId, account_id: accountId, kind, pan_last4: pan.slice(-4), pan_enc: encrypt(pan),
    cvv_enc: encrypt(String(randomInt(100, 1000))), expiry: exp, name_on_card: String(nameOnCard).slice(0, 26),
    status: kind === 'virtual' || active ? 'active' : 'ordered', pin_hash: null, block_reason: null, replaced_by: null,
    created_at: now(), activated_at: kind === 'virtual' || active ? now() : null
  };
  insert('cards', card);
  insert('card_controls', { card_id: card.id, online_enabled: 1, international_enabled: 0, contactless_enabled: 1, atm_enabled: kind === 'physical' ? 1 : 0, daily_limit_minor: 5_000_000 });
  return card;
}

export function ownedCard(userId, cardId) {
  const c = one('SELECT * FROM cards WHERE id = ?', cardId);
  if (!c) throw notFound('Card');
  if (c.user_id !== userId) throw forbidden();
  return c;
}

export function view(c) {
  const k = one('SELECT * FROM card_controls WHERE card_id = ?', c.id);
  const spent = one(`SELECT COALESCE(SUM(amount_minor),0) s FROM transactions WHERE type = 'card_purchase' AND status = 'completed' AND json_extract(metadata,'$.cardId') = ? AND created_at >= ?`, c.id, startOfDay()).s;
  return {
    id: c.id, kind: c.kind, last4: c.pan_last4, expiry: c.expiry, nameOnCard: c.name_on_card, status: c.status, accountId: c.account_id,
    blockReason: c.block_reason, hasPin: !!c.pin_hash, createdAt: c.created_at,
    controls: { online: !!k.online_enabled, international: !!k.international_enabled, contactless: !!k.contactless_enabled, atm: !!k.atm_enabled, dailyLimitMinor: k.daily_limit_minor },
    spentTodayMinor: spent
  };
}
export const list = userId => all("SELECT * FROM cards WHERE user_id = ? AND (status NOT IN ('replaced','blocked') OR created_at > ?) ORDER BY kind DESC, created_at", userId, now() - 30 * 864e5).map(view);

/** Returns full card data for a short-lived on-screen reveal. Caller must have done PIN step-up. */
export function reveal(user, cardId) {
  const c = ownedCard(user.id, cardId);
  if (['blocked', 'replaced'].includes(c.status)) throw new AppError(423, 'card_blocked', 'This card is blocked.');
  // Until it is activated, the card number is the proof that the customer holds the physical card.
  if (needsActivation(c)) throw new AppError(409, 'not_activated', 'Activate this card first. Its number is printed on the card we sent you.');
  audit('user', user.id, 'card.details_viewed', { targetType: 'card', targetId: c.id });
  const pan = decrypt(c.pan_enc);
  return { pan: pan.replace(/(\d{4})(?=\d)/g, '$1 '), cvv: decrypt(c.cvv_enc), expiry: c.expiry, nameOnCard: c.name_on_card, visibleForMs: 30_000 };
}

const needsActivation = c => c.kind === 'physical' && ['ordered', 'inactive'].includes(c.status);
export function assertActivatable(c) {
  if (!needsActivation(c)) throw new AppError(409, 'not_activatable', 'This card does not need activation.');
}
/** Activation needs the full card number printed on the card (the app shows only the last 4 and
 *  will not reveal the rest before activation). Wrong numbers are counted per card (audit H3).
 *  The caller has checked the banking PIN and the new card PIN's format. */
export function activate(user, cardId, { cardNumber, cardPin }) {
  const c = ownedCard(user.id, cardId);
  assertActivatable(c);
  const A = config.auth;
  if (recentFailures('card_activation', c.id, A.cardActivationWindowMs) >= A.maxCardActivationFailures)
    throw new AppError(429, 'activation_paused', 'Too many wrong card numbers. Try again tomorrow or contact support.');
  const typed = Buffer.from(String(cardNumber || '').replace(/\D/g, '')), pan = Buffer.from(decrypt(c.pan_enc));
  if (typed.length !== pan.length || !timingSafeEqual(typed, pan)) {
    recordFailure('card_activation', c.id);
    audit('user', user.id, 'card.activation_failed', { targetType: 'card', targetId: c.id });
    throw bad('card_number_mismatch', 'The card number does not match the card we sent you.');
  }
  update('cards', c.id, { status: 'active', activated_at: now(), pin_hash: hashPin(cardPin) });
  notify(user.id, 'security', 'Card activated', `Your physical card ending ${c.pan_last4} is active.`);
  audit('user', user.id, 'card.activated', { targetType: 'card', targetId: c.id });
}

export function setFrozen(user, cardId, frozen) {
  const c = ownedCard(user.id, cardId);
  if (frozen && c.status !== 'active') throw new AppError(409, 'not_active', 'Only an active card can be frozen.');
  if (!frozen && c.status !== 'frozen') throw new AppError(409, 'not_frozen', 'This card is not frozen.');
  update('cards', c.id, { status: frozen ? 'frozen' : 'active' });
  notify(user.id, 'security', frozen ? 'Card frozen' : 'Card unfrozen', frozen ? `Payments with card ending ${c.pan_last4} will be declined until you unfreeze it.` : `Card ending ${c.pan_last4} works again.`);
  audit('user', user.id, frozen ? 'card.frozen' : 'card.unfrozen', { targetType: 'card', targetId: c.id });
}

export function changePin(user, cardId, newPin) {
  const c = ownedCard(user.id, cardId);
  if (c.kind !== 'physical') throw bad('virtual_no_pin', 'Virtual cards do not use a PIN.');
  if (!['active', 'frozen'].includes(c.status)) throw new AppError(409, 'not_active', 'Activate the card first.');
  update('cards', c.id, { pin_hash: hashPin(newPin) });
  notify(user.id, 'security', 'Card PIN changed', `The PIN of card ending ${c.pan_last4} was changed.`);
  audit('user', user.id, 'card.pin_changed', { targetType: 'card', targetId: c.id });
}

const CONTROL_COLS = [['online', 'online_enabled'], ['international', 'international_enabled'], ['contactless', 'contactless_enabled'], ['atm', 'atm_enabled']];
/** True when the change widens what the card can do: a control switched on, or a higher daily
 *  limit. Such changes need PIN / biometrics (audit H2); tightening does not. */
export function loosens(card, b) {
  const k = one('SELECT * FROM card_controls WHERE card_id = ?', card.id);
  return CONTROL_COLS.some(([key, col]) => b[key] === true && !k[col])
    || (Number.isSafeInteger(b.dailyLimitMinor) && b.dailyLimitMinor > k.daily_limit_minor);
}

export function setControls(user, cardId, b) {
  const c = ownedCard(user.id, cardId);
  const patch = {};
  for (const [k, col] of CONTROL_COLS)
    if (typeof b[k] === 'boolean') patch[col] = b[k] ? 1 : 0;
  if (b.dailyLimitMinor !== undefined) {
    if (!Number.isSafeInteger(b.dailyLimitMinor) || b.dailyLimitMinor < 10_000 || b.dailyLimitMinor > 10_000_000) throw bad('limit_range', 'Daily card limit must be between ₱100 and ₱100,000.');
    patch.daily_limit_minor = b.dailyLimitMinor;
  }
  update('card_controls', c.id, patch, 'card_id');
  audit('user', user.id, 'card.controls_changed', { targetType: 'card', targetId: c.id, details: patch });
  return view(one('SELECT * FROM cards WHERE id = ?', c.id));
}

/** Replace (damaged) or report lost/stolen. Old card is permanently blocked; a new one is issued. */
export function replace(user, cardId, reason) {
  const c = ownedCard(user.id, cardId);
  if (['blocked', 'replaced'].includes(c.status)) throw new AppError(409, 'already_blocked', 'This card was already blocked and replaced.');
  return tx(() => {
    const next = createCard(user.id, c.account_id, c.kind, c.name_on_card);
    const old = one('SELECT * FROM card_controls WHERE card_id = ?', c.id);
    update('card_controls', next.id, { online_enabled: old.online_enabled, international_enabled: old.international_enabled, contactless_enabled: old.contactless_enabled, atm_enabled: old.atm_enabled, daily_limit_minor: old.daily_limit_minor }, 'card_id');
    update('cards', c.id, { status: reason === 'damaged' ? 'replaced' : 'blocked', block_reason: reason, replaced_by: next.id });
    notify(user.id, 'security', reason === 'damaged' ? 'Replacement card ordered' : `Card reported ${reason}`,
      `Card ending ${c.pan_last4} is ${reason === 'damaged' ? 'replaced' : 'permanently blocked'}. Your new ${c.kind} card ends ${next.pan_last4}${c.kind === 'physical' ? ' and will arrive in 5 to 7 business days' : ''}.`);
    audit('user', user.id, 'card.replaced', { targetType: 'card', targetId: c.id, details: { reason } });
    return view(one('SELECT * FROM cards WHERE id = ?', next.id));
  });
}

export function orderPhysical(user, accountId) {
  if (one("SELECT id FROM cards WHERE user_id = ? AND kind = 'physical' AND status NOT IN ('blocked','replaced')", user.id)) throw new AppError(409, 'has_physical', 'You already have a physical card.');
  const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', user.id);
  const c = createCard(user.id, accountId, 'physical', `${p.first_name} ${p.last_name}`);
  notify(user.id, 'system', 'Physical card ordered', `Your card ending ${c.pan_last4} will arrive in 5 to 7 business days. Activate it in the app when it arrives.`);
  return view(c);
}

/**
 * Card network authorization (sandbox merchant terminal / e-commerce gateway).
 * Applies status and controls, then debits the account through the transaction engine.
 */
export function authorizePurchase(user, cardId, { amountMinor, merchant, channel = 'online', international = false, session, idempotencyKey = null }) {
  const c = ownedCard(user.id, cardId);
  const k = one('SELECT * FROM card_controls WHERE card_id = ?', c.id);
  const decline = reason => { notify(user.id, 'transaction', 'Card payment declined', `${fmt(amountMinor)} at ${merchant}: ${reason}`); audit('system', null, 'card.declined', { targetType: 'card', targetId: c.id, details: { reason } }); throw new AppError(402, 'card_declined', reason); };
  if (c.status === 'frozen') decline('Card is frozen.');
  if (c.status !== 'active') decline('Card is not active.');
  if (channel === 'online' && !k.online_enabled) decline('Online payments are turned off for this card.');
  if (channel === 'contactless' && !k.contactless_enabled) decline('Contactless payments are turned off.');
  if (channel === 'atm' && !k.atm_enabled) decline('ATM withdrawals are turned off.');
  if (international && !k.international_enabled) decline('International payments are turned off for this card.');
  const spent = view(c).spentTodayMinor;
  if (spent + amountMinor > k.daily_limit_minor) decline('Daily card limit reached.');
  const source = one('SELECT * FROM bank_accounts WHERE id = ?', c.account_id);
  return sendMoney({
    user, session, source, type: 'card_purchase', rail: 'card', category: 'shopping', amountMinor, feeMinor: 0,
    counterpartyName: merchant, counterpartyKey: 'card:' + merchant, creditCode: 'CLEARING_CARD',
    metadata: { cardId: c.id, last4: c.pan_last4, channel, international }, allowDuplicate: true, idempotencyKey
  });
}

export const cardTransactions = (userId, cardId) => {
  ownedCard(userId, cardId);
  return all(`SELECT * FROM transactions WHERE user_id = ? AND type IN ('card_purchase','refund') AND json_extract(metadata,'$.cardId') = ? ORDER BY created_at DESC LIMIT 100`, userId, cardId);
};
