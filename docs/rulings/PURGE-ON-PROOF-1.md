# PURGE-ON-PROOF-1 - a store deletion's purge deletes only what it can prove it may

Status: in force (2026-12-25). Scope: the steps that run after a store's delete commits (`lib/store-erasure-deps.ts`, `lib/store-media-purge.ts`, `lib/dead-letter.ts`).

## The two rules

**1. An archived class is deleted only when the records archive holds it.** Ruling RECORDS-ARCHIVE-1 copies the merchant's tax papers,
expense receipts and import files out of `stores/<storeId>/` into `records-archive/v1/` before anything is destroyed. The purge that
empties that folder therefore reads the store's manifest first and refuses when it is missing, or when it does not list a file that is
there. A purge that ran before the archive, or after an archive that failed, would destroy the only copy. Media (product images, fonts,
PWA icons, models, barcodes) is not in the archive and needs no manifest. `assertArchiveHoldsRecords` is the one place that decides, and
`tests/unit/store-private-purge-archive.test.ts` holds it.

**2. A failed message is matched to an erasure by the account id, never by an address or a phone** (Ahmad, 2026-12-25: "match on the
erasure record's own identifiers ... drop the body-phone match"). An address can be a shared inbox, and a phone can be named in a
message body rather than being the number the message was addressed to - neither is proof of who a message was for, and a failed
message cannot be un-deleted. So the shopper-facing senders now carry the account id with the queued message (the store's customer SMS
dispatcher passes it today), a parked entry keeps it, and `dropRecipientDeadLetters` matches on `storeId` + `userId` and nothing else.

**Purge on proof, age sweep for the rest.** An entry that carries no account id is left alone. It is not stranded: the failed-message
age sweep (`lib/failed-message-age.ts`) removes by age, not by who a message was to, and it runs count-only while
`FAILED_MESSAGE_EXPIRY_APPLY` is off. Anyone adding a shopper-facing sender later has to pass the id, or their entries wait for that
sweep.

## What a store deletion still deletes, and what it keeps

- **Deletes**: the store's R2 media, its private files (transfer receipts and refund proofs included - Ahmad chose not to keep them, and
  the archived classes only once the manifest proves the copy), its customer-intelligence objects, its vectors, its VAT-change records,
  its platform D1 rows, and the failed mails and texts that carry the store's id.
- **Keeps**: everything the records archive and the fiscal archive hold, in their own trees, for their own retention. Nothing in this
  ruling shortens a retention period.
- **Unchanged**: the closed-store purge and `PURGE_HELD`. Neither is touched here, and no dry-run gate is added.

## Switches

`FAILED_MESSAGE_EXPIRY_APPLY` and `ERASE_WHOLE_BACKLOG` stay off. Nothing in this ruling turns a purge on.
