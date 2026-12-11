-- E-mail sign-in codes (canon decision 46: merchants sign in with a passkey or an e-mailed code). Expand-only (D07-021): a NEW
-- table, nothing existing is touched. Kept apart from verification_tokens on purpose, so a code mailed for SIGN-IN can never answer an
-- enrolment / step-up / reset proof and the reverse (the hash also carries the purpose). Same rules as those codes: 6 digits hashed at
-- rest, 5 tries, single use, 10 minutes (Decision 36), send cap counted in one batch.
CREATE TABLE login_codes (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- 0 until the code is within the send cap and will be mailed; a code that is not sent never becomes usable
  sent INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX login_codes_user ON login_codes (user_id);
