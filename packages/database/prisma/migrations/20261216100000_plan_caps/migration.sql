-- PLAN-CAPS-1216 (Ahmad): product and storage ceilings on every PAID plan, applied to ALL stores, existing and new.
-- Expand-only data update of the three public rows: `limits` keeps every other key (jsonb merge), nothing is deleted, no store is reassigned.
-- A store already over a cap keeps its data and cannot add more (assertWithinLimit); hidden rows (free / pro / comped / founding_free) are NOT touched.
-- The numbers live in PLAN_CAPS (packages/shared/src/schemas/plan-limits.ts); tests/unit/plan-caps.test.ts pins this file to it.
-- Idempotent: running it again sets the same values.

-- PLAN-CAP:basic
UPDATE plans SET limits = limits || '{"maxProducts":500,"maxStorageMb":2048}'::jsonb, updated_at = CURRENT_TIMESTAMP WHERE code = 'basic';
-- PLAN-CAP:growth
UPDATE plans SET limits = limits || '{"maxProducts":5000,"maxStorageMb":20480}'::jsonb, updated_at = CURRENT_TIMESTAMP WHERE code = 'growth';
-- PLAN-CAP:business
UPDATE plans SET limits = limits || '{"maxProducts":50000,"maxStorageMb":102400}'::jsonb, updated_at = CURRENT_TIMESTAMP WHERE code = 'business';
