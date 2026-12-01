// KYC & compliance engine: onboarding state machine, identity/document/liveness checks via the
// e-KYC adapter, sanctions screening, customer risk classification, manual review queue.
// NOTE: simulated verification does NOT satisfy BSP / AMLC requirements. A licensed e-KYC
// provider and a compliance officer review are required before production use.
import { one, all, insert, update, tx } from '../db/index.js';
import { id, now, sha256, bad, AppError, str, hashPin } from '../lib/util.js';
import { kycCheck } from '../adapters/sandbox.js';
import { openAccount } from './accounts.js';
import { notify } from './notifications.js';
import { audit } from './audit.js';
import { createCard } from './cards.js';

export const STEPS = ['contact', 'personal', 'address', 'employment', 'identity', 'selfie', 'pin', 'biometric', 'review', 'submitted'];
export const ID_TYPES = [
  { code: 'philsys', name: 'PhilSys national ID', pattern: '^\\d{12,16}$', hint: '12 to 16 digits' },
  { code: 'passport', name: 'Philippine passport', pattern: '^[A-Z]\\d{7}[A-Z]?$', hint: 'e.g. P1234567A' },
  { code: 'drivers', name: "Driver's license", pattern: '^[A-Z]\\d{2}-?\\d{2}-?\\d{6}$', hint: 'e.g. N01-23-456789' },
  { code: 'umid', name: 'UMID', pattern: '^\\d{4}-?\\d{7}-?\\d$', hint: 'e.g. 0123-4567890-1' },
  { code: 'prc', name: 'PRC ID', pattern: '^\\d{7}$', hint: '7 digits' }
];

const ensureProfile = userId => { if (!one('SELECT user_id FROM customer_profiles WHERE user_id = ?', userId)) insert('customer_profiles', { user_id: userId, updated_at: now() }); };
const advance = (user, step) => { if (STEPS.indexOf(step) > STEPS.indexOf(user.onboarding_step)) update('users', user.id, { onboarding_step: step }); };
function age(d) { const b = new Date(d), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--; return a; }

export function savePersonal(user, b) {
  const p = { first_name: str(b.firstName, 60), middle_name: str(b.middleName, 60), last_name: str(b.lastName, 60), birth_date: str(b.birthDate, 10), nationality: str(b.nationality || 'Filipino', 40), gender: str(b.gender, 20) };
  if (!p.first_name || !p.last_name) throw bad('name_required', 'Enter your first and last name as shown on your ID.');
  if (!/^[\p{L} .'-]+$/u.test(p.first_name + p.last_name + p.middle_name)) throw bad('name_invalid', 'Names can only contain letters, spaces, dots, apostrophes and hyphens.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.birth_date) || isNaN(new Date(p.birth_date))) throw bad('birthdate_invalid', 'Enter your birth date.');
  if (age(p.birth_date) < 18) throw bad('underage', 'You must be at least 18 years old to open an account.');
  if (age(p.birth_date) > 120) throw bad('birthdate_invalid', 'Check your birth date.');
  ensureProfile(user.id); update('customer_profiles', user.id, { ...p, updated_at: now() }, 'user_id'); advance(user, 'address');
}
export function saveAddress(user, b) {
  const p = { address_line: str(b.addressLine, 120), barangay: str(b.barangay, 60), city: str(b.city, 60), province: str(b.province, 60), postal_code: str(b.postalCode, 4) };
  if (!p.address_line || !p.city || !p.province) throw bad('address_required', 'Enter your street, city and province.');
  if (!/^\d{4}$/.test(p.postal_code)) throw bad('postal_invalid', 'Postal codes in the Philippines have 4 digits.');
  ensureProfile(user.id); update('customer_profiles', user.id, { ...p, updated_at: now() }, 'user_id'); advance(user, 'employment');
}
export const INCOME_BANDS = ['Below ₱10,000', '₱10,000 – ₱30,000', '₱30,001 – ₱60,000', '₱60,001 – ₱150,000', 'Above ₱150,000'];
export function saveEmployment(user, b) {
  const p = { employment_status: str(b.employmentStatus, 30), employer: str(b.employer, 80), occupation: str(b.occupation, 60), income_band: str(b.incomeBand, 40), source_of_funds: str(b.sourceOfFunds, 40) };
  if (!['employed', 'self_employed', 'business_owner', 'student', 'retired', 'unemployed', 'ofw'].includes(p.employment_status)) throw bad('employment_invalid', 'Choose your employment status.');
  if (!INCOME_BANDS.includes(p.income_band)) throw bad('income_invalid', 'Choose your monthly income range.');
  if (!p.source_of_funds) throw bad('sof_required', 'Tell us your main source of funds.');
  if (['employed', 'self_employed', 'business_owner', 'ofw'].includes(p.employment_status) && !p.occupation) throw bad('occupation_required', 'Enter your occupation.');
  // simple customer risk classification
  const risk = p.income_band === 'Above ₱150,000' || p.source_of_funds === 'other' ? 'medium' : 'low';
  ensureProfile(user.id); update('customer_profiles', user.id, { ...p, risk_rating: risk, updated_at: now() }, 'user_id'); advance(user, 'identity');
}

function kycRow(userId) {
  let k = one('SELECT * FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId);
  if (!k || k.status === 'rejected') {
    k = { id: id('kyc_'), user_id: userId, status: 'not_started', document_status: 'missing', selfie_status: 'missing', created_at: now(), updated_at: now() };
    insert('kyc_verifications', k);
    k = one('SELECT * FROM kyc_verifications WHERE id = ?', k.id);
  }
  return k;
}
export function saveIdentity(user, b) {
  const t = ID_TYPES.find(x => x.code === b.idType);
  if (!t) throw bad('id_type', 'Choose an ID type.');
  const n = str(b.idNumber, 24).toUpperCase();
  if (!new RegExp(t.pattern).test(n)) throw bad('id_number', `Check your ID number (${t.hint}).`);
  if (!b.frontImage || typeof b.frontImage !== 'string' || !b.frontImage.startsWith('data:image/') || b.frontImage.length > 1_500_000) throw bad('id_image', 'Add a clear photo of the front of your ID.');
  const k = kycRow(user.id);
  // Only a hash + masked value of the ID number are stored. The image is passed to the e-KYC
  // provider and not retained by this sandbox (production: encrypted object storage, retention policy).
  update('kyc_verifications', k.id, { id_type: t.code, id_number_masked: '•••• ' + n.replace(/-/g, '').slice(-4), id_number_hash: sha256(n), document_status: 'captured', updated_at: now() });
  advance(user, 'selfie');
}
export function saveSelfie(user, b) {
  const frames = Array.isArray(b.frames) ? b.frames.filter(f => typeof f === 'string' && f.startsWith('data:image/') && f.length < 900_000) : [];
  if (frames.length < 2) throw bad('liveness_frames', 'We need a short liveness check. Follow the prompts on screen.');
  const k = kycRow(user.id);
  // Frames go to the e-KYC provider for passive liveness; only the outcome is kept here.
  update('kyc_verifications', k.id, { selfie_status: 'captured', liveness_score: null, updated_at: now() });
  advance(user, 'pin');
}
export function savePin(user, pin) {
  update('users', user.id, { pin_hash: hashPin(pin) });
  advance(user, 'biometric');
}

export function submit(user) {
  const p = one('SELECT * FROM customer_profiles WHERE user_id = ?', user.id);
  const k = kycRow(user.id);
  const missing = [];
  if (!user.mobile_verified || !user.email_verified) missing.push('contact');
  if (!p?.first_name) missing.push('personal');
  if (!p?.city) missing.push('address');
  if (!p?.income_band) missing.push('employment');
  if (k.document_status !== 'captured') missing.push('identity');
  if (k.selfie_status !== 'captured') missing.push('selfie');
  if (!user.pin_hash) missing.push('pin');
  if (missing.length) throw bad('onboarding_incomplete', 'Some steps are not finished yet.', { missing });
  // A verification is submitted once. Re-submitting must never reset one that is already with the
  // provider, in manual / sanctions review, or approved (that would bypass the review).
  if (k.status !== 'not_started') throw new AppError(409, 'already_submitted', 'Your details were already submitted for verification.');
  update('kyc_verifications', k.id, { status: 'submitted', provider_ref: 'KYC' + id().slice(0, 10), updated_at: now() });
  update('users', user.id, { status: 'pending_review', onboarding_step: 'submitted' });
  audit('user', user.id, 'kyc.submitted');
  // The provider responds asynchronously; the job runner (processDecisions) picks it up.
  return status(user.id);
}

export function applyDecision(userId, decision, reason, reviewer = 'ekyc_provider') {
  return tx(() => {
    const user = one('SELECT * FROM users WHERE id = ?', userId);
    const k = one('SELECT * FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId);
    if (!user || !k) return;
    if (decision === 'manual_review') {
      update('kyc_verifications', k.id, { status: 'manual_review', reason, updated_at: now() });
      if (!one("SELECT id FROM compliance_reviews WHERE subject_type = 'kyc' AND subject_id = ? AND status = 'open'", k.id))
        insert('compliance_reviews', { id: id('cr_'), subject_type: 'kyc', subject_id: k.id, user_id: userId, reason, status: 'open', created_at: now() });
      return;
    }
    if (decision === 'rejected') {
      update('kyc_verifications', k.id, { status: 'rejected', reason, document_status: 'rejected', reviewed_by: reviewer, updated_at: now() });
      update('users', userId, { status: 'rejected', onboarding_step: 'identity' });
      notify(userId, 'security', 'Verification unsuccessful', reason);
      return;
    }
    // An automated approval can never override an open compliance review (manual or sanctions):
    // only a staff decision closes it. Staff decisions pass their admin id as `reviewer`.
    if (reviewer === 'ekyc_provider' && (k.status === 'manual_review' || one("SELECT id FROM compliance_reviews WHERE subject_type = 'kyc' AND subject_id = ? AND status = 'open'", k.id))) {
      audit('system', null, 'kyc.auto_approval_blocked', { targetType: 'user', targetId: userId, details: { kycId: k.id } });
      return;
    }
    update('kyc_verifications', k.id, { status: 'approved', reason: null, document_status: 'verified', selfie_status: 'verified', reviewed_by: reviewer, updated_at: now() });
    if (!one('SELECT id FROM bank_accounts WHERE user_id = ?', userId)) {
      const main = openAccount(userId, 'checking', 'Main account', { primary: true });
      openAccount(userId, 'savings', 'Savings');
      const p = one('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', userId);
      createCard(userId, main.id, 'virtual', `${p.first_name} ${p.last_name}`, { active: true });
    }
    update('users', userId, { status: 'active' });
    notify(userId, 'system', 'Your account is ready', 'Identity verified. Your main account, savings account and virtual card are now active.');
    audit('system', reviewer, 'kyc.approved', { targetType: 'user', targetId: userId });
  });
}

/** Background job: simulates the e-KYC provider callback ~4 s after submission. */
export function processDecisions() {
  for (const k of all("SELECT k.*, p.first_name, p.last_name FROM kyc_verifications k JOIN customer_profiles p ON p.user_id = k.user_id WHERE k.status = 'submitted' AND k.updated_at < ?", now() - 4000)) {
    const r = kycCheck({ idNumber: (k.id_number_masked || '').replace(/\D/g, ''), frames: k.selfie_status === 'captured' ? 2 : 0, fullName: `${k.first_name} ${k.last_name}` });
    update('kyc_verifications', k.id, { liveness_score: r.liveness, sanctions_hit: r.sanctions ? 1 : 0, updated_at: now() });
    applyDecision(k.user_id, r.decision, r.reason || null);
  }
}

export function status(userId) {
  const u = one('SELECT status, onboarding_step FROM users WHERE id = ?', userId);
  const k = one('SELECT status, reason, id_type, id_number_masked FROM kyc_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId);
  return { userStatus: u.status, step: u.onboarding_step, kycStatus: k?.status || 'not_started', reason: k?.reason || null, idType: k?.id_type || null };
}

export function retry(user) {
  if (user.status !== 'rejected') throw new AppError(409, 'not_rejected', 'Your verification is not in a rejected state.');
  update('users', user.id, { status: 'onboarding', onboarding_step: 'identity' });
  kycRow(user.id);
}
