-- MFA lost-device recovery (MFA-RECOVERY-24H-1222): a person with no authenticator and no unused recovery code proves the mailbox, then WAITS
-- 24 hours (the owner is told and can cancel) before the second factor is removed. Expand-only (D07-021): two NEW tables, nothing existing
-- is touched. admin_audit limits its event names with a CHECK that SQLite cannot widen in place, so the recovery events get their own
-- audit table of the same shape; the PDPL export and erasure cover both. No code or hash of a code is ever copied to it.
CREATE TABLE mfa_recovery_requests (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash           TEXT NOT NULL,         -- sha256 of the 6-digit mailbox code, bound to this request id
  cancel_hash         TEXT,                  -- sha256 of the 256-bit secret in the cancel mail's link; it finds the request
  created_at          INTEGER NOT NULL,      -- epoch ms
  confirm_expires_at  INTEGER NOT NULL,      -- the mailbox code lives 30 minutes
  confirmed_at        INTEGER,               -- mailbox proven: the 24 h clock starts here
  eligible_at         INTEGER,               -- confirmed_at + 24 h: the earliest the reset can complete
  expires_at          INTEGER,               -- eligible_at + 24 h: after this the request is dead
  confirm_attempts    INTEGER NOT NULL DEFAULT 0,
  complete_attempts   INTEGER NOT NULL DEFAULT 0,
  cancelled_at        INTEGER,
  cancelled_reason    TEXT,
  completed_at        INTEGER
);
CREATE INDEX mfa_recovery_user ON mfa_recovery_requests (user_id, created_at);
CREATE UNIQUE INDEX mfa_recovery_cancel_secret ON mfa_recovery_requests (cancel_hash);

CREATE TABLE mfa_recovery_audit (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  event    TEXT NOT NULL CHECK (event IN ('mfa_recovery_requested','mfa_recovery_confirmed','mfa_recovery_cancelled','mfa_recovery_completed')),
  user_id  TEXT NOT NULL,            -- no FK: the trail outlives an erasure, pseudonymised (Ruling ID-20)
  email    TEXT NOT NULL,
  actor    TEXT NOT NULL,
  at       INTEGER NOT NULL,
  detail   TEXT
);
CREATE INDEX mfa_recovery_audit_user_at ON mfa_recovery_audit (user_id, at);
