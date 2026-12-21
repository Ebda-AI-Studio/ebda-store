-- A rotated refresh token may hand out ONE sibling cookie (a lost renewal answer, or a parallel tab). The second
-- presentation of the same rotated token is reuse. NULL = no sibling issued yet. Expand-only.
ALTER TABLE refresh_tokens ADD COLUMN sibling_issued_at TEXT;
