# RECORDS-ARCHIVE-1

> Section: 2026-12-25 — a store deletion copies the accounting records it destroys into a write-once archive first (branch `feat/records-archive-1225`)

Ruling RECORDS-ARCHIVE-1 (Ahmad, 2026-12-25: "No just the data so we be honest about privacy and save legally") — deleting a store destroys records the law keeps. `StoreService.delete` deletes `journal_entries`, `expenses`, `purchase_orders` and their lines in its own transaction, and the merchant's own documents in the store's private folder (`stores/<storeId>/` in `ebda-private`: tax papers, expense receipts, transfer receipts, import files) are deleted with the store. The fiscal archive (Rulings MONEYB-4, FISCAL-ARCHIVE-1) already keeps the issued documents, the archived orders and Ebda's own VAT rows; it never held these. Now `archiveStoreRecords` (`apps/api/src/lib/records-archive-pg.ts`, `apps/api/src/lib/records-archive.ts`) copies them out first.

Layout, in the same private bucket as the fiscal archive and outside every prefix any purge or rotation lists (`stores/`, `exports/`, `store-do-backups/`, `audit-archive/`):

- `records-archive/v1/data/<storeId>.ndjson.gz` — one JSON object per line, `t` = `journal` | `expense` | `purchase_order`, gzipped.
- `records-archive/v1/files/<storeId>/<sha256>` — every object under the store's private folder, byte for byte, under the hash of its own bytes.
- `records-archive/v1/manifests/<storeId>.json` — written LAST, after every object it lists has been read back and hashed: counts, the data object's sha256 and size, every file with its name, key, sha256 and size, and `retainUntilMax` = the latest row date + 7 years (`RETENTION_YEARS`, the same constant the fiscal archive uses).

ORDER: one step, before every destructive statement. On the Postgres path it runs inside the deletion's own transaction, immediately after `archiveFiscalRecords` and before the first `DELETE` (a test reads `store.service.ts` and asserts the order). A store on its Durable Object keeps these rows — its erasure anonymises, it never wipes — so only its documents are copied there, before the DO is closed and before `archiveDoStoreFiscal`.

FAIL CLOSED: any read, write or verify error throws `RecordsArchiveError`, the transaction rolls back, nothing is deleted, and the deletion can be retried. The data object is read back and checksummed before the manifest exists, so the manifest never claims a copy that is not there.

WRITE-ONCE: an archive is written only when its checksum differs from the manifest already present, and a run that would write FEWER rows than the manifest records is refused (`WOULD_SHRINK`), so a short retry can never replace a longer record. A retry that finds nothing changed writes nothing.

PII: the rows carry amounts, dates, references, statuses and lines. Actor ids (`postedBy`, `createdBy`, `receivedBy`) and the receipt OCR blob are left out; buyer and shopper data was never in these tables.

WHICH DOCUMENTS, and why TRANSFER RECEIPTS ARE EXCLUDED (Ahmad, 2026-12-25: "Drop them yes"). The copy takes the record classes by the folder they live in under `stores/<storeId>/` in `ebda-private`: `tax-documents/` (tax papers), `receipts/` (expense receipts) and `catalogimport-` (the files of an import job). `instapay-receipts/` — the payer's transfer screenshot — is NOT copied: it is the one document class that can carry the payer's name, account and mobile, and a picture cannot be stripped of them. The payment itself is kept as data, because the payments erasure nulls the payer and keeps the amount, the date, the status and the transfer reference, so the legal record survives without the person. `instapay-refunds/` is the same kind of payment proof and is excluded for the same reason. Product images, fonts, PWA icons, models and barcodes are media, not records. `EXCLUDED_DOCUMENT_FOLDERS` holds the list, and `isArchivedDocument` is the one test both the copy and the tests read — this is a decision, not an oversight, and adding the class back would copy personal data into a 7-year archive.

Known boundary: this archive covers the deletion path that destroys these rows today. If the private-file purge (held PR #1837) lands, it must call this step before it deletes anything, or the documents it removes will have no copy.

Evidence: `tests/unit/records-archive.test.ts` — the archive is written and the manifest comes last; tax papers, expense receipts and import files are records while a transfer receipt, a refund proof and media are not (and the source filters them the same way); a failed copy throws and leaves no manifest; the deletion calls it before the first destructive statement; no purge path lists the tree (a walk of `apps`, `packages` and `scripts` finds the prefix only in these modules and their test); the copied rows carry no personal fields and keep the money fields. NOT verified: a run against the real bucket and a real store deletion. Cost if wrong: if this step is removed or made to fail open, the books, expenses and purchase orders of a deleted store are destroyed with it and cannot be rebuilt; the fiscal archive would still hold the per-order documents and Ebda's VAT rows.

## A retry cannot overwrite or shrink what is held (2026-12-29)

A document's key is the hash of its own bytes, so a second attempt writes a changed document as a NEW object: the earlier bytes are
never overwritten, and a copy interrupted part way cannot corrupt the copy before it. A retry carries forward every file the manifest
already lists, so it can never rewrite the manifest smaller, and the "already done" test compares each name with its hash rather than
counting files. The manifest is written only after the data object AND every listed document have been read back and hashed, so its
presence is a claim about what is actually there.
