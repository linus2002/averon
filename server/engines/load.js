// Mobile load & data engine: network detection, product catalogue, purchase and history.
// A purchase debits the customer like a bill payment (bills limits, CLEARING_BILLS payable).
// The network is asked for the top-up only after the payment completed; if it rejects the top-up,
// the debit is reversed through the ledger.
import { one, all, insert, update } from '../db/index.js';
import { id, now, bad, fmt } from '../lib/util.js';
import { owned } from './accounts.js';
import { sendMoney, reverseTransaction, view } from './transactions.js';
import { notify } from './notifications.js';
import { log } from './audit.js';
import { LOAD_NETWORKS, loadCatalog, detectNetwork, loadTopUp } from '../adapters/sandbox.js';

/** Accepts 09XXXXXXXXX or +639XXXXXXXXX; returns the local 11-digit form. */
export function localMobile(m) {
  const d = String(m || '').replace(/[\s-]/g, '');
  if (/^09\d{9}$/.test(d)) return d;
  if (/^\+639\d{9}$/.test(d)) return '0' + d.slice(3);
  throw bad('invalid_mobile', 'Enter a valid mobile number (09XX XXX XXXX).');
}
export const networks = () => LOAD_NETWORKS.map(n => ({ code: n.code, name: n.name }));

export function catalog(mobile, network) {
  const m = mobile ? localMobile(mobile) : null;
  const detected = m ? detectNetwork(m) : null;
  const net = network || detected;
  // TM and TNT share number prefixes with Globe and Smart (and numbers can be ported), so a prefix
  // only suggests a network; the customer confirms or picks it.
  const hint = !m ? null : detected
    ? `Looks like ${LOAD_NETWORKS.find(n => n.code === detected).name}. If this is a TM, TNT or ported number, pick the network.`
    : 'We could not tell the network from this number. Pick it below (TM and TNT are always picked manually).';
  return { mobile: m, detected, hint, network: net, networks: networks(), products: net ? loadCatalog(net) : [] };
}

export function recent(userId) {
  return all(`SELECT lp.mobile, lp.network, MAX(lp.created_at) last FROM load_purchases lp JOIN transactions t ON t.id = lp.transaction_id
    WHERE lp.user_id = ? AND t.status = 'completed' GROUP BY lp.mobile, lp.network ORDER BY last DESC LIMIT 5`, userId)
    .map(r => ({ mobile: r.mobile, network: r.network, networkName: LOAD_NETWORKS.find(n => n.code === r.network)?.name, lastAt: r.last }));
}
export function history(userId) {
  return all(`SELECT lp.*, t.amount_minor, t.status FROM load_purchases lp JOIN transactions t ON t.id = lp.transaction_id WHERE lp.user_id = ? ORDER BY lp.created_at DESC LIMIT 50`, userId)
    .map(r => ({ transactionId: r.transaction_id, mobile: r.mobile, network: r.network, networkName: LOAD_NETWORKS.find(n => n.code === r.network)?.name, product: r.product_name, amountMinor: r.amount_minor, status: r.status, providerRef: r.provider_ref, createdAt: r.created_at }));
}

export function buy({ user, session, accountId, mobile, network, productCode, idempotencyKey }) {
  const m = localMobile(mobile);
  const net = LOAD_NETWORKS.find(n => n.code === network);
  if (!net) throw bad('network', 'Choose the mobile network.');
  const product = (loadCatalog(net.code) || []).find(p => p.code === productCode);
  if (!product) throw bad('product', 'Choose a load or promo.');
  const source = owned(user.id, accountId);
  const t = sendMoney({
    user, session, source, type: 'mobile_load', rail: 'biller', category: 'bills', amountMinor: product.priceMinor,
    counterpartyName: `${net.name} · ${product.name}`, counterpartyKey: `load:${m}`, creditCode: 'CLEARING_BILLS',
    idempotencyKey, allowDuplicate: true, metadata: { mobile: m, network: net.code, productCode: product.code }
  });
  if (t.replayed) return t;
  const lp = { id: id('ld_'), user_id: user.id, transaction_id: t.id, mobile: m, network: net.code, product_code: product.code, product_name: product.name, provider_ref: null, created_at: now() };
  insert('load_purchases', lp);
  // The network is only asked to top up once the payment has actually completed. A payment declined
  // by the fraud rules never delivers; one held for review is delivered by deliverApproved() if staff
  // approve it (and stays undelivered if they reject it).
  if (t.status !== 'completed') return t;
  const r = deliver(lp, product.priceMinor);
  if (!r.ok) throw bad('load_failed', `${r.error} Your money was returned.`);
  return { ...view(one('SELECT * FROM transactions WHERE id = ?', t.id)), providerRef: r.ref };
}

/** Asks the network to top up a paid purchase. On rejection the payment is reversed through the
 *  ledger. Either way the customer gets exactly one message about the load. */
function deliver(lp, priceMinor) {
  const net = LOAD_NETWORKS.find(n => n.code === lp.network);
  const r = loadTopUp({ mobile: lp.mobile, network: lp.network, productCode: lp.product_code });
  if (!r.ok) {
    reverseTransaction(lp.transaction_id, r.error, { quiet: true });
    notify(lp.user_id, 'transaction', 'Load not sent', `${lp.product_name} to ${lp.mobile} failed: ${r.error} ${fmt(priceMinor)} was returned to your account.`);
    return r;
  }
  update('load_purchases', lp.id, { provider_ref: r.ref });
  notify(lp.user_id, 'transaction', 'Load sent', `${lp.product_name} (${fmt(priceMinor)}) was sent to ${lp.mobile} on ${net?.name || lp.network}. Ref ${r.ref}.`);
  return r;
}

/** Background job: delivers loads whose payment completed after a fraud review. */
export function deliverApproved() {
  let n = 0;
  for (const lp of all(`SELECT lp.*, t.amount_minor FROM load_purchases lp JOIN transactions t ON t.id = lp.transaction_id
      WHERE lp.provider_ref IS NULL AND t.status = 'completed'`)) {
    try { deliver(lp, lp.amount_minor); n++; } catch (e) { log('error', 'load delivery failed', { id: lp.id, error: e.message }); }
  }
  return n;
}
