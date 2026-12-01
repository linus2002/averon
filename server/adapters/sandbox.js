// Integration adapters. Each export is an interface the production build replaces with an
// authorized provider (InstaPay / PESONet participant API, QR Ph switch, biller aggregator,
// e-KYC vendor, SMS gateway, email, push). In sandbox mode they are deterministic mocks.
//
// NOTHING here talks to a real bank. No live endpoints, credentials or partnerships are
// implied. Sandbox outcomes are driven by test values documented in docs/SANDBOX.md:
//   - transfer amount ending in .13  -> receiving bank declines (failed)
//   - transfer amount ending in .77  -> stays pending, settles ~20 s later
//   - transfer amount ending in .31  -> accepted as pending, then returned by the receiving bank (failed)
//   - PESONet                        -> always pending, settles in the next batch (~30 s)
//   - recipient account ending 0000  -> account not found
//   - government ID number ending 000 -> KYC rejected; ending 999 -> manual review
import { insert, one } from '../db/index.js';
import { id, now, token } from '../lib/util.js';
import { config } from '../config.js';

const outbox = (userId, channel, destination, subject, body) =>
  insert('notification_outbox', { id: id('ob_'), user_id: userId, channel, destination, subject, body, status: config.sandbox ? 'sandboxed' : 'sent', created_at: now() });

/** SMS / email / push providers. */
export const messaging = {
  sms: (userId, mobile, body) => outbox(userId, 'sms', mobile, null, body),
  email: (userId, email, subject, body) => outbox(userId, 'email', email, subject, body),
  push: (userId, title, body) => outbox(userId, 'push', null, title, body)
};

/** Receiving institutions reachable over InstaPay / PESONet (participant directory). */
export const BANKS = [
  ['BPI', 'Bank of the Philippine Islands'], ['BDO', 'BDO Unibank'], ['MBTC', 'Metrobank'], ['LBP', 'Land Bank of the Philippines'],
  ['PNB', 'Philippine National Bank'], ['RCBC', 'RCBC'], ['SECB', 'Security Bank'], ['UBP', 'UnionBank'], ['CHIB', 'China Bank'],
  ['EWB', 'EastWest Bank'], ['GCASH', 'GCash (e-wallet)'], ['MAYA', 'Maya (e-wallet)'], ['GOTYME', 'GoTyme Bank'], ['SEABANK', 'SeaBank']
].map(([code, name]) => ({ code, name }));

const initials = s => s.split(' ').map(w => w[0] + '•••').join(' ');
const NAMES = ['Maria Santos', 'Jose Reyes', 'Ana Cruz', 'Mark Bautista', 'Grace Villanueva', 'Paolo Garcia', 'Kristine Ramos', 'Miguel Torres'];

/** Name inquiry (recipient verification) on external rails. */
export function nameInquiry(bankCode, accountNumber) {
  if (!BANKS.find(b => b.code === bankCode)) return { ok: false, error: 'Unknown bank.' };
  if (!/^\d{10,16}$/.test(accountNumber)) return { ok: false, error: 'Account numbers are 10 to 16 digits.' };
  if (accountNumber.endsWith('0000')) return { ok: false, error: 'The receiving bank could not find this account.' };
  // Sandbox test number: accounts ending in 9999 belong to a watchlisted person (sanctions screening test).
  if (accountNumber.endsWith('9999')) return { ok: true, maskedName: initials('Juan Dela Cruz'), fullName: 'DELA CRUZ, Juan (sanctioned)' };
  const name = NAMES[[...accountNumber].reduce((s, c) => s + +c, 0) % NAMES.length];
  return { ok: true, maskedName: initials(name), fullName: name };
}

/** InstaPay / PESONet submission. Returns the rail's immediate response. */
export function submitTransfer(rail, { amountMinor }) {
  const cents = amountMinor % 100;
  const providerRef = (rail === 'pesonet' ? 'PN' : 'IP') + token(6).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  if (cents === 13) return { status: 'failed', providerRef, reason: 'The receiving bank declined the transfer.' };
  if (cents === 31) return { status: 'pending', providerRef, settleAfter: now() + 20e3, outcome: 'returned' };
  if (rail === 'pesonet') return { status: 'pending', providerRef, settleAfter: now() + 30e3 };
  if (cents === 77) return { status: 'pending', providerRef, settleAfter: now() + 20e3 };
  return { status: 'completed', providerRef };
}
/** Poll a pending rail transfer (used by the background settlement job).
 *  Outcomes: pending | completed | failed (rejected or returned by the receiving bank, with a reason). */
export function pollTransfer(settlement) {
  if (!settlement.settle_after || now() < settlement.settle_after) return { status: 'pending' };
  let sent = {}; try { sent = JSON.parse(settlement.response || '{}'); } catch {}
  if (sent.outcome === 'returned') return { status: 'failed', reason: 'The receiving bank returned the transfer (account closed or name mismatch).' };
  return { status: 'completed' };
}

/** Biller aggregator: account validation and payment posting. */
export function billerValidate(biller, reference) {
  if (!new RegExp(biller.reference_pattern).test(reference)) return { ok: false, error: `Check your ${biller.reference_label.toLowerCase()}. ${biller.reference_hint || ''}`.trim() };
  if (reference.endsWith('0000')) return { ok: false, error: `${biller.name} could not find this ${biller.reference_label.toLowerCase()}.` };
  return { ok: true };
}
export const billerPay = () => ({ status: 'completed', confirmation: 'BC' + token(5).toUpperCase().replace(/[^A-Z0-9]/g, '7') });

/** e-KYC vendor: document + liveness checks and watchlist screening. */
export function kycCheck({ idNumber, frames, fullName }) {
  const sanctions = config.risk.watchlist.some(w => fullName && fullName.toLowerCase().includes(w));
  if (sanctions) return { decision: 'manual_review', reason: 'Possible watchlist match. A compliance officer will review.', sanctions: true, liveness: 0.9 };
  const liveness = frames >= 2 ? 0.93 : 0.4;
  if (liveness < 0.8) return { decision: 'rejected', reason: 'We could not confirm the selfie was live. Retake it in good light.', liveness };
  if (idNumber.endsWith('000')) return { decision: 'rejected', reason: 'The ID could not be verified. Make sure it is valid and not expired.', liveness };
  if (idNumber.endsWith('999')) return { decision: 'manual_review', reason: 'Your documents need a quick manual check.', liveness };
  return { decision: 'approved', liveness };
}

/** Over-the-counter cash agent network (cash in / cash out reference codes). */
export const cashAgents = [
  { code: 'AGT_STORE', name: 'Partner convenience stores', etaText: 'Pay at the counter, credited in minutes' },
  { code: 'AGT_PAWN', name: 'Partner remittance centers', etaText: 'Pay at the counter, credited in minutes' }
];

export const merchantByRef = ref => one('SELECT * FROM merchants WHERE account_ref = ?', ref);

// ----- mobile load aggregator (sandbox) --------------------------------------------------------
// Networks, number prefixes and a product catalogue. Prefixes only suggest a network: numbers can
// be ported, so the customer can always pick another one. Promo names are generic sandbox items.
export const LOAD_NETWORKS = [
  { code: 'globe', name: 'Globe', prefixes: ['0905', '0906', '0915', '0916', '0917', '0926', '0927', '0935', '0936', '0945', '0953', '0954', '0955', '0956', '0965', '0966', '0967', '0975', '0977', '0995', '0996', '0997'] },
  { code: 'tm', name: 'TM', prefixes: [] },
  { code: 'smart', name: 'Smart', prefixes: ['0907', '0908', '0909', '0910', '0912', '0918', '0919', '0920', '0921', '0928', '0929', '0930', '0938', '0939', '0946', '0947', '0948', '0949', '0950', '0951', '0961', '0963', '0968', '0969', '0970', '0981', '0989', '0998', '0999'] },
  { code: 'tnt', name: 'TNT', prefixes: [] },
  { code: 'dito', name: 'DITO', prefixes: ['0895', '0896', '0897', '0898', '0991', '0992', '0993', '0994'] }
];
const REGULAR = [15, 20, 30, 50, 100, 150, 300, 500, 1000];
const PROMOS = [
  ['data_1d', 'Data 1 GB', '1 GB data, valid 1 day', 1500, 'data'],
  ['data_3d', 'Data 3 GB', '3 GB data, valid 3 days', 5000, 'data'],
  ['data_7d', 'Data 10 GB', '10 GB data, valid 7 days', 9900, 'data'],
  ['data_30d', 'Data 25 GB', '25 GB data, valid 30 days', 29900, 'data'],
  ['combo_7d', 'Data + calls 7 days', '8 GB data, unlimited calls and texts to all networks, valid 7 days', 12900, 'combo'],
  ['combo_30d', 'Data + calls 30 days', '30 GB data, unlimited calls and texts to all networks, valid 30 days', 49900, 'combo'],
  ['text_7d', 'Unli texts 7 days', 'Unlimited texts to all networks, valid 7 days', 3000, 'calls']
];
export function loadCatalog(network) {
  const n = LOAD_NETWORKS.find(x => x.code === network);
  if (!n) return null;
  return [
    ...REGULAR.map(v => ({ code: `reg_${v}`, kind: 'regular', name: `₱${v.toLocaleString('en-PH')} load`, description: 'Regular load for calls, texts and data', priceMinor: v * 100 })),
    ...PROMOS.map(([code, name, description, priceMinor, kind]) => ({ code: `${n.code}_${code}`, kind, name, description, priceMinor }))
  ];
}
export const detectNetwork = mobile => LOAD_NETWORKS.find(n => n.prefixes.includes(String(mobile).slice(0, 4)))?.code || null;
/** Sandbox provider: numbers ending in 0000 are "not active on the network" (failure path for testing). */
export function loadTopUp({ mobile }) {
  if (/0000$/.test(mobile)) return { ok: false, error: 'The network did not accept this number. Check that it is active.' };
  return { ok: true, ref: 'LD' + token(6).toUpperCase().replace(/[^A-Z0-9]/g, '8') };
}
