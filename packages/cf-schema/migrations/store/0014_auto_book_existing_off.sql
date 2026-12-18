-- Hand-written (AUTO-BOOK-EXISTING-1215, Ahmad: "Yupa on, rest off"). AUTO-BOOK-DEFAULT-1 made an absent `autoBook` mean ON, but no
-- store existing before it ever chose: all of them would start booking real, billable parcels on their next confirmed order.
-- Two records, both inside existing JSON (expand-only, no schema change):
--  1. STORE LEVEL: store_config.settings.autoBookDefault = false for every store that exists now (it has a store_profile row),
--     except Yupa (true). A courier row without its own `autoBook` follows it, so a courier connected, re-created or made the
--     default LATER by such a store stays OFF. A store created after this has no profile row when this runs: absent = ON.
--  2. ROW LEVEL: every courier row that exists now and has no choice is saved as `autoBook: false` (the admin switch reads it).
-- Idempotent: only absent keys are written.
-- YUPA_STORE_SLUG: the store is found by its slug in `store_profile`. If the slug is not exactly this, Yupa stays OFF (the safe side).
INSERT OR IGNORE INTO "store_config" ("store_id") SELECT "store_id" FROM "store_profile";
UPDATE "store_config"
   SET "settings" = json_set(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBookDefault', json('false'))
 WHERE "store_id" IN (SELECT "store_id" FROM "store_profile")
   AND json_extract(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBookDefault') IS NULL;
UPDATE "shipping_carrier_configs"
   SET "settings" = json_set(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBook', json('false'))
 WHERE json_extract(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBook') IS NULL;
UPDATE "store_config"
   SET "settings" = json_set("settings", '$.autoBookDefault', json('true'))
 WHERE "store_id" IN (SELECT "store_id" FROM "store_profile" WHERE "slug" = 'yupa');
UPDATE "shipping_carrier_configs"
   SET "settings" = json_set("settings", '$.autoBook', json('true'))
 WHERE "store_id" IN (SELECT "store_id" FROM "store_profile" WHERE "slug" = 'yupa')
   AND json_extract("settings", '$.autoBook') = 0;
