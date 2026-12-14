-- NEGATIVE CONTROL for the expand-only migration guard (canon D07-021, Decision 8). Deliberately destructive; never applied anywhere.
-- scripts/foundation/migration-guard.mjs must exit 1 on this file (the CI step `Negative control` and tests/unit/migration-guard-ci.test.ts).
-- It lives outside any `migrations/` directory so the real scan never picks it up.
ALTER TABLE products DROP COLUMN legacy_sku;
ALTER TABLE orders RENAME COLUMN total TO grand_total;
DROP TABLE old_carts;
