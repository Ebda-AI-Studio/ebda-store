-- Hand-written (AUTO-BOOK-EXISTING-1215, Ahmad: "Yupa on, rest off"). AUTO-BOOK-DEFAULT-1 made an absent `autoBook` mean ON, but no
-- store existing before it ever chose: all of them would start booking real, billable parcels on their next confirmed order.
-- So every courier row that exists now is saved as `autoBook: false`, except Yupa's, which is saved as `true`. A store created
-- after this has no rows when this runs, so it keeps absent = ON. Expand-only (a data write inside existing settings JSON),
-- idempotent (re-running writes the same values; a row the merchant already set is kept: only absent keys are written).
-- YUPA_STORE_SLUG: the store is found by its slug in `store_profile`. If the slug is not exactly this, Yupa stays OFF (the safe side).
UPDATE "shipping_carrier_configs"
   SET "settings" = json_set(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBook', json('false'))
 WHERE json_extract(CASE WHEN json_valid("settings") THEN "settings" ELSE '{}' END, '$.autoBook') IS NULL;
UPDATE "shipping_carrier_configs"
   SET "settings" = json_set("settings", '$.autoBook', json('true'))
 WHERE "store_id" IN (SELECT "store_id" FROM "store_profile" WHERE "slug" = 'yupa')
   AND json_extract("settings", '$.autoBook') = 0;
