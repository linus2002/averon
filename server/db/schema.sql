-- Core banking schema (SQLite dialect; maps 1:1 to PostgreSQL types for production).
-- Money is always INTEGER minor units (centavos). Ledger tables are append-only (triggers below).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  mobile TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  pin_hash TEXT,
  status TEXT NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding','pending_review','active','rejected','locked','closed')),
  mobile_verified INTEGER NOT NULL DEFAULT 0,
  email_verified INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  failed_pins INTEGER NOT NULL DEFAULT 0,
  pin_locked_until INTEGER,
  onboarding_step TEXT NOT NULL DEFAULT 'contact',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  first_name TEXT, middle_name TEXT, last_name TEXT, birth_date TEXT, nationality TEXT, gender TEXT,
  address_line TEXT, barangay TEXT, city TEXT, province TEXT, postal_code TEXT,
  employment_status TEXT, employer TEXT, occupation TEXT, income_band TEXT, source_of_funds TEXT,
  risk_rating TEXT NOT NULL DEFAULT 'low' CHECK (risk_rating IN ('low','medium','high')),
  marketing_consent INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS kyc_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  id_type TEXT, id_number_masked TEXT, id_number_hash TEXT,
  document_status TEXT NOT NULL DEFAULT 'missing',
  selfie_status TEXT NOT NULL DEFAULT 'missing',
  liveness_score REAL,
  sanctions_hit INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started','submitted','manual_review','approved','rejected')),
  reason TEXT, provider_ref TEXT, reviewed_by TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_kyc_user ON kyc_verifications(user_id);

CREATE TABLE IF NOT EXISTS otp_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
  destination TEXT NOT NULL,
  cooldown_key TEXT,                -- resend cooldown key when it is not the destination (audit NS3)
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trusted_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT NOT NULL,
  name TEXT,
  biometric_key_hash TEXT,          -- device-bound secret for biometric unlock (sandbox stand-in for Keychain/Keystore key)
  trusted_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  family TEXT NOT NULL,             -- refresh-token family for reuse detection
  device_id TEXT, device_name TEXT, ip TEXT,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  access_expires_at INTEGER NOT NULL, refresh_expires_at INTEGER NOT NULL,
  step_up_until INTEGER,            -- unused (audit L40: the step-up window was never enforced; PIN/biometric proof is per request)
  revoked_at INTEGER, revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS ix_sessions_device ON sessions(user_id, device_id, created_at);

-- Failed security checks counted per account over a rolling window (account recovery, quick unlock,
-- card activation). Keyed by account, never by IP, so changing networks does not reset them.
CREATE TABLE IF NOT EXISTS auth_failures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,               -- 'recovery' | 'unlock' | 'card_activation'
  subject TEXT NOT NULL,            -- user id, card id, or a normalized identifier for unknown accounts
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_auth_failures ON auth_failures(kind, subject, created_at);
CREATE INDEX IF NOT EXISTS ix_otp_user ON otp_challenges(user_id, created_at);
CREATE INDEX IF NOT EXISTS ix_otp_dest ON otp_challenges(destination, created_at);

-- Ledger ----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  currency TEXT NOT NULL DEFAULT 'PHP',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT REFERENCES transactions(id),
  description TEXT NOT NULL,
  reverses_entry_id TEXT REFERENCES journal_entries(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_postings (
  id TEXT PRIMARY KEY,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  direction TEXT NOT NULL CHECK (direction IN ('debit','credit')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_postings_account ON ledger_postings(ledger_account_id);
CREATE INDEX IF NOT EXISTS ix_postings_entry ON ledger_postings(journal_entry_id);

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','captured')),
  created_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_holds_account ON holds(ledger_account_id, status);

CREATE TRIGGER IF NOT EXISTS trg_postings_immutable_u BEFORE UPDATE ON ledger_postings BEGIN SELECT RAISE(ABORT, 'ledger postings are immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_postings_immutable_d BEFORE DELETE ON ledger_postings BEGIN SELECT RAISE(ABORT, 'ledger postings are immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_journal_immutable_u BEFORE UPDATE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal entries are immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_journal_immutable_d BEFORE DELETE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal entries are immutable'); END;

-- Customer accounts -----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_number TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('checking','savings','goal')),
  nickname TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'PHP',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','restricted','closing','closed')),
  restriction_reason TEXT,          -- internal (staff) reason, back office only
  status_message TEXT,              -- what the customer sees about the status (audit H17)
  ledger_account_id TEXT NOT NULL UNIQUE REFERENCES ledger_accounts(id),
  is_primary INTEGER NOT NULL DEFAULT 0,
  interest_rate_bps INTEGER NOT NULL DEFAULT 0,
  opened_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_accounts_user ON bank_accounts(user_id);

CREATE TABLE IF NOT EXISTS linked_bank_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  bank_code TEXT NOT NULL, bank_name TEXT NOT NULL,
  account_name TEXT NOT NULL, account_number_masked TEXT NOT NULL, account_number_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL, removed_at INTEGER
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  rail TEXT,                                  -- lux, own, instapay, pesonet, qrph, biller, card, otc, internal
  direction TEXT NOT NULL CHECK (direction IN ('debit','credit','internal')),
  status TEXT NOT NULL CHECK (status IN ('initiated','pending','authorized','processing','completed','failed','cancelled','reversed','refunded')),
  source_account_id TEXT REFERENCES bank_accounts(id),
  dest_account_id TEXT REFERENCES bank_accounts(id),
  counterparty_name TEXT, counterparty_detail TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'PHP',
  purpose TEXT, note TEXT, category TEXT NOT NULL DEFAULT 'other',
  idempotency_key TEXT,
  risk_score INTEGER, risk_decision TEXT,
  failure_reason TEXT,
  external_ref TEXT,
  related_transaction_id TEXT REFERENCES transactions(id),
  metadata TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_tx_user_created ON transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_tx_status ON transactions(status);

CREATE TABLE IF NOT EXISTS transaction_events (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  status TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_txe_tx ON transaction_events(transaction_id);

CREATE TABLE IF NOT EXISTS transaction_fees (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  kind TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0), created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS transfer_quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS beneficiaries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  rail TEXT NOT NULL CHECK (rail IN ('lux','instapay','pesonet')),
  name TEXT NOT NULL, nickname TEXT,
  bank_code TEXT, bank_name TEXT,
  account_number TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_benef_user ON beneficiaries(user_id);

CREATE TABLE IF NOT EXISTS payment_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  amount_minor INTEGER, note TEXT, qr_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled','expired')),
  paid_transaction_id TEXT REFERENCES transactions(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS merchants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, mcc TEXT NOT NULL,
  category TEXT NOT NULL, account_ref TEXT NOT NULL UNIQUE, ledger_account_id TEXT REFERENCES ledger_accounts(id)
);

CREATE TABLE IF NOT EXISTS billers (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL,
  reference_label TEXT NOT NULL, reference_pattern TEXT NOT NULL, reference_hint TEXT,
  fee_minor INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS saved_billers (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), biller_id TEXT NOT NULL REFERENCES billers(id),
  reference TEXT NOT NULL, nickname TEXT, created_at INTEGER NOT NULL, removed_at INTEGER,
  UNIQUE (user_id, biller_id, reference)
);

CREATE TABLE IF NOT EXISTS bill_payments (
  id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
  biller_id TEXT NOT NULL REFERENCES billers(id), reference TEXT NOT NULL,
  schedule_id TEXT REFERENCES scheduled_payments(id), confirmation_code TEXT
);

CREATE TABLE IF NOT EXISTS scheduled_payments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('bill','goal_deposit','transfer')),
  payload TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  frequency TEXT NOT NULL CHECK (frequency IN ('once','weekly','monthly')),
  next_run_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed','cancelled')),
  last_run_at INTEGER, last_transaction_id TEXT, last_error TEXT, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('virtual','physical')),
  pan_last4 TEXT NOT NULL, pan_enc TEXT NOT NULL, cvv_enc TEXT NOT NULL, expiry TEXT NOT NULL, name_on_card TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ordered','inactive','active','frozen','blocked','replaced')),
  pin_hash TEXT, block_reason TEXT, replaced_by TEXT,
  created_at INTEGER NOT NULL, activated_at INTEGER
);

CREATE TABLE IF NOT EXISTS card_controls (
  card_id TEXT PRIMARY KEY REFERENCES cards(id),
  online_enabled INTEGER NOT NULL DEFAULT 1, international_enabled INTEGER NOT NULL DEFAULT 0,
  contactless_enabled INTEGER NOT NULL DEFAULT 1, atm_enabled INTEGER NOT NULL DEFAULT 1,
  daily_limit_minor INTEGER NOT NULL DEFAULT 5000000
);

CREATE TABLE IF NOT EXISTS savings_goals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), account_id TEXT NOT NULL UNIQUE REFERENCES bank_accounts(id),
  name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'i-target', target_minor INTEGER NOT NULL CHECK (target_minor > 0), target_date TEXT,
  auto_schedule_id TEXT REFERENCES scheduled_payments(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','closed')), created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS interest_records (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES bank_accounts(id), period_date TEXT NOT NULL,
  rate_bps INTEGER NOT NULL, balance_minor INTEGER NOT NULL, gross_minor INTEGER NOT NULL, tax_minor INTEGER NOT NULL,
  net_minor INTEGER NOT NULL, transaction_id TEXT REFERENCES transactions(id), created_at INTEGER NOT NULL,
  UNIQUE (account_id, period_date)
);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), category TEXT NOT NULL,
  monthly_limit_minor INTEGER NOT NULL CHECK (monthly_limit_minor > 0), UNIQUE (user_id, category)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('transaction','security','reminder','system')),
  title TEXT NOT NULL, body TEXT NOT NULL, data TEXT, read_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notif_user ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  push INTEGER NOT NULL DEFAULT 1, email INTEGER NOT NULL DEFAULT 1, sms INTEGER NOT NULL DEFAULT 1,
  transaction_alerts INTEGER NOT NULL DEFAULT 1, security_alerts INTEGER NOT NULL DEFAULT 1,
  reminders INTEGER NOT NULL DEFAULT 1, announcements INTEGER NOT NULL DEFAULT 1, marketing INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notification_outbox (   -- sandbox delivery log for push/email/SMS adapters
  id TEXT PRIMARY KEY, user_id TEXT, channel TEXT NOT NULL, destination TEXT, subject TEXT, body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent', created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_limits (
  user_id TEXT NOT NULL REFERENCES users(id), channel TEXT NOT NULL,
  per_txn_minor INTEGER NOT NULL, daily_minor INTEGER NOT NULL,
  PRIMARY KEY (user_id, channel)
);

CREATE TABLE IF NOT EXISTS fee_schedule (
  channel TEXT PRIMARY KEY, fee_minor INTEGER NOT NULL CHECK (fee_minor >= 0), updated_by TEXT, updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS risk_events (
  id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), transaction_id TEXT REFERENCES transactions(id),
  rule TEXT NOT NULL, score INTEGER NOT NULL, decision TEXT NOT NULL, details TEXT, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS compliance_reviews (
  id TEXT PRIMARY KEY, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, user_id TEXT REFERENCES users(id),
  reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected')),
  decided_by TEXT, notes TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
);

CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer','maker','checker','superadmin')), created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admin_users(id), token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_approvals (     -- maker-checker queue for sensitive admin actions
  id TEXT PRIMARY KEY, action TEXT NOT NULL, payload TEXT NOT NULL, reason TEXT NOT NULL,
  maker_id TEXT NOT NULL REFERENCES admin_users(id), checker_id TEXT REFERENCES admin_users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','failed')),
  result TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, actor_type TEXT NOT NULL, actor_id TEXT, action TEXT NOT NULL,
  target_type TEXT, target_id TEXT, ip TEXT, details TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_actor ON audit_logs(actor_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_audit_immutable_u BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_immutable_d BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;

CREATE TABLE IF NOT EXISTS reconciliation_records (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, total_debits INTEGER NOT NULL, total_credits INTEGER NOT NULL,
  balanced INTEGER NOT NULL, mismatches TEXT, run_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS external_settlements (
  id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL REFERENCES transactions(id), rail TEXT NOT NULL,
  provider_ref TEXT NOT NULL, status TEXT NOT NULL, settle_after INTEGER, response TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  transaction_id TEXT REFERENCES transactions(id),
  category TEXT NOT NULL CHECK (category IN ('general','dispute','unauthorized','account_closure','card','technical','limit_increase')),
  subject TEXT NOT NULL, message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  resolution TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- ----- time deposits -------------------------------------------------------------------------
-- Each deposit is held in its own locked bank account (type 'goal', status 'restricted') so the
-- ledger, statements and reconciliation cover it. Interest is paid once, at maturity.
CREATE TABLE IF NOT EXISTS time_deposits (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL UNIQUE REFERENCES bank_accounts(id),
  payout_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  principal_minor INTEGER NOT NULL CHECK (principal_minor > 0),
  term_months INTEGER NOT NULL CHECK (term_months > 0), rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0),
  opened_at INTEGER NOT NULL, matures_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','matured','broken')),
  gross_interest_minor INTEGER, tax_minor INTEGER, net_interest_minor INTEGER,
  placement_transaction_id TEXT, payout_transaction_id TEXT, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_td_user ON time_deposits(user_id, status);

-- ----- mobile load & data ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS load_purchases (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
  mobile TEXT NOT NULL, network TEXT NOT NULL, product_code TEXT NOT NULL, product_name TEXT NOT NULL,
  provider_ref TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_load_user ON load_purchases(user_id, created_at);

-- ----- money requests & bill splits ------------------------------------------------------------
-- A request asks one specific customer (payer) to pay the requester. A split creates one request
-- per participant. Paying a request is an on-us transfer into the requester's main account.
CREATE TABLE IF NOT EXISTS bill_splits (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL,
  total_minor INTEGER NOT NULL CHECK (total_minor > 0), own_share_minor INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS money_requests (
  id TEXT PRIMARY KEY, requester_id TEXT NOT NULL REFERENCES users(id), payer_id TEXT NOT NULL REFERENCES users(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), note TEXT, split_id TEXT REFERENCES bill_splits(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','declined','cancelled','expired')),
  transaction_id TEXT REFERENCES transactions(id), created_at INTEGER NOT NULL, decided_at INTEGER, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mr_payer ON money_requests(payer_id, status);
CREATE INDEX IF NOT EXISTS idx_mr_requester ON money_requests(requester_id, status);

-- ----- rewards -----------------------------------------------------------------------------------
-- Points ledger: balance = SUM(points). Earning is idempotent per source transaction; a reversed
-- or refunded purchase gets one matching negative entry. Redemptions pay cashback via the ledger.
CREATE TABLE IF NOT EXISTS reward_entries (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('earn','clawback','redeem','bonus')),
  points INTEGER NOT NULL, source_transaction_id TEXT REFERENCES transactions(id), cashback_transaction_id TEXT REFERENCES transactions(id),
  description TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (kind, source_transaction_id)
);
CREATE INDEX IF NOT EXISTS idx_rewards_user ON reward_entries(user_id, created_at);
