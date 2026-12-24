-- MFA-RESET-RULE-1222: a lost-device reset needs a password at least 7 days old, so the row has to say when it last changed. Expand-only
-- (D07-021): one nullable column and a trigger, no row is rewritten. NULL = not changed since this migration; the code then reads
-- `updated_at`, which every password write has always set, so an old password can only look newer than it is, never older.
ALTER TABLE users ADD COLUMN password_changed_at INTEGER; -- epoch ms
-- A trigger and not the writers: it also sees the operator scripts, and a Worker from before this column (deploy window, rollback).
CREATE TRIGGER users_password_changed AFTER UPDATE OF password_hash ON users
WHEN NEW.password_hash IS NOT OLD.password_hash
BEGIN
  UPDATE users SET password_changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE id = NEW.id;
END;
