# Plan: expiry for image backup copies (design only, switched off)

## How the copies are stored today

| Copy               | Where                                                                         | Layout                                      | Expiry                              |
| ------------------ | ----------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------- |
| Database backups   | R2 `ebda-db-backups` `cf/daily`, `cf/weekly`, `cf/monthly`                    | one folder per day                          | 7 / 28 / 93 days (bucket lifecycle) |
| Image copies       | R2 `ebda-db-backups` `media/objects/<etag>/<key>.age` + `media/manifest.json` | one copy per content of each source image   | none; removed by hand on request    |
| Off-account mirror | the owner's Mac, `media/`                                                     | the copies that were the newest when pulled | never pruned                        |

## What would expire, and after how long

Level 1, coded in `scripts/ops/lib/media-expiry.mjs`: **older** copies of an image (`previous` in the manifest), 93 days
after they were replaced. 93 is the age of the oldest database backup, so no restorable database is left without images.

Never chosen: the newest copy of any image, in use or deleted. A lifecycle rule cannot do this (it goes by age and would
delete the only copy of an old, live image), so the choice has to be code that reads the manifest.

**Level 1 alone does little.** Uploads normally get a new key, so few images have older copies, and the copy of a
**deleted** image is its newest copy: it stays for ever. That is what keeps an erased person's receipt photo.

Level 2, **not coded, needs the owner's decision**: every copy of an image deleted at the source, 93 days after
`deletedAt`. It deletes the last copy. Before it is built: check each candidate against a fresh, non-empty listing of
`ebda-media`, and stop if more than a set share would go (a listing that fails short would mark live images deleted).

## Restoring a store

A database refers to images by their source key. `media/manifest.json` maps each key to its newest copy, which level 1
never removes. One limit: if a key was overwritten more than 93 days ago, a restore gets the newer picture.

## Before the switch can go on

1. A `remove` call for R2, a dry report in the nightly job, and dropping removed keys from `previous`.
2. `backupMedia` loses `previous` when a key disappears and returns with the same content, and keeps only the last 10.
   Copies lost that way are in no manifest and are never chosen. Fix first, then count the unlisted ones.
3. The owner's yes.

## Undo

Switch off: nothing further is removed. A removed copy **cannot be brought back from R2** (no versioning). The Mac mirror
holds it only if it pulled it while it was the newest. The mirror is never pruned, so it also keeps erased images: that
needs its own decision.

## Cost

Saves practically nothing. Measured 2026-11-10: 259 images, 23.6 MB. R2 includes 10 GB a month free; above that it is
$0.015 per GB-month ($0.0185 from 2027). The reason to do this is keeping erased data no longer than promised, not money.

## Not covered: the per-store copies in the private bucket

`store-do-backups/<store>/<day>/` and `d1-backups/<name>/<day>/` have no expiry either. Each day folder is complete on
its own, so a bucket lifecycle rule would work there. A single-store restore takes the day the operator names; no code
picks an old day by itself, so the number is a choice about how far back an operator may need to go (35 days proposed).
One thing to change with it: the backup sweep treats a store with no objects as new, so a store whose backups had failed
for longer than the limit would look new instead of missing.
