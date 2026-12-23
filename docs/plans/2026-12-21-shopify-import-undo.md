# Shopify import: undo by batch (register row 1058)

## Gap (re-checked against origin/main 2026-12-21)

No undo exists: `git grep -i "undo\|rollback" apps/api/src/services/shopify-import*.ts apps/api/src/routes/shopify-import.routes.ts` = 0.
Import, publish, cancel exist (#1324 #1330 #1346 #1347). A merchant who imports the wrong shop or a bad batch cannot take it back.

## Design

`POST /stores/:storeId/shopify-import/:jobId/undo` -> `undoImport(storeId, jobId)` (extras service). Job must be review/done/failed/cancelled.
Looks ONLY at items this job `created` (never the merchant's own, never an earlier import's).

- Only draft products UNCHANGED since the import go. Everything else is KEPT and reported with its title and a reason: LIVE (published or visible), SOLD (an order line), NAMED (a coupon or promotion), EDITED (changed by the merchant, or something added to it), HIDDEN (a collection or page shoppers cannot see).
- Product: soft-deleted. The row stays and nothing purges it. `GET …/shopify-import/:jobId/removed` lists what this undo removed for 30 days, and `POST …/restore` brings one back (its claim names a live product again, so no later import copies it). Counts as edited: written more than 10 seconds after it was made (the import's own two writes come right after each other), a size or picture written later, any stock, any row in a merchant relation (reviews, bundles, another collection, ...).
- Collection / page: NEVER deleted (default of 2026-12-22, until Ahmad says otherwise). There is no trash a merchant could restore one from: a page is erased on delete, and a deleted collection comes back only through the "Undo" message shown right after deleting it by hand. The undo only reads them: hidden ones stay hidden and are reported, their claims stay `created`.
- A later import of the same shop therefore finds them: it makes no second copy and links its new products to the old collections. They stay hidden until the merchant shows them; publishing the second import does not (the rule for collections of an earlier import, unchanged). Links to any collection the imports of this shop made do not count as an edit, so that second import can be undone too.
- What only the AI wrote is not an edit. The autofill writes new drafts by itself (empty text fields, and a category for a product that has none). Its writer sets `products.ai_only_updated_at` equal to `updated_at` while nobody else has written the row, and marks the category link `source = 'ai'`. Any write by the merchant moves `updated_at` away from the mark for good. Rows from before this change have no mark and are kept.
- The write carries the condition (one statement, with the newest timestamps the read saw), so a publish or an edit between the read and the write keeps the item. Only in the read: a coupon or promotion that names the item. What is gone is read back; only that is marked. A draft the AI wrote in between is looked at again, three times at most.
- Sizes and colours: the importer writes a draft's options itself, so an untouched draft with options is removed like any other. An edit that writes no product column (an option or value renamed, reordered or deleted, a size deleted or switched off, tags, its place in a collection, the text of a picture) moves the product's `updatedAt` (`lib/mark-product-edited.ts`). Such an edit made before this change was deployed left no trace, so an import started before it (no `editsTracked` in the job's options) keeps every draft and lists it as UNSURE.
- "Only the AI" means a run nobody asked for (the autopilot). Text or a category from a run the merchant started keeps the draft.
- A coupon or promotion saved while the undo deletes: the product is brought back and listed as NAMED. One saved after that names a deleted product.
- Still not noticed: an edit within 10 seconds of the product's creation.
- Not noticed: a product taken out of, moved within, or added by hand to a collection the imports of this shop made (the link rows have no timestamp).
- Claim row of a removed product set to `undone` (history stays; a later import of the same shop makes the product again).
- Idempotent; tenant scope through the one store layer; every query carries storeId.
  Not built here: the admin button (needs the visual gate), slug-redirect clean-up (a dangling old-handle redirect just 404s).

## Tests (workerd, `apps/api/workers-do/shopify-import.test.ts`, describe "undo by batch")

removes untouched drafts and leaves every collection and page row as it was; repeat deletes nothing; keeps LIVE/SOLD/NAMED with reasons; tells visible from hidden collections and pages; keeps an edited draft and one in the merchant's own collection (EDITED); a second import after an undo makes no second copy and can be undone too; a product published between the check and the write is not trashed; AI text and an AI category do not keep a draft; an AI write never hides an edit by the merchant; an AI write between the check and the write is looked at again; never touches merchant-made products; cross-store 404 + running job 409; re-import after undo works.
