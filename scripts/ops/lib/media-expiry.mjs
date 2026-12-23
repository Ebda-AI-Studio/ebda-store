// Which image backup copies may expire (docs/plans/2026-12-22-media-backup-expiry.md). DESIGN ONLY: nothing calls this, no
// storage delete exists, and the switch is off. Deleting a backup cannot be undone, so turning it on is the owner's decision.
//
// `media/manifest.json` (backupMedia in cf-backup.mjs) holds, per source key, the NEWEST copy (`backupKey`) and the older
// ones (`previous`). A bucket lifecycle rule cannot be used here: it goes by age, and the only copy of a live image gets old.

export const MEDIA_EXPIRY_ENABLED = false;
/** As long as the oldest database backup (`cf/monthly/`, 93 days), so a restored database never outlives its images. */
export const MEDIA_EXPIRY_DAYS = 93;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The older copies that are past their time. NEVER the newest copy of any image, whether the image is still in use or was
 * deleted at the source. An older copy was replaced no later than the entry's `copiedAt`, so that date is the latest it can
 * have stopped being the newest; a date that cannot be read keeps the copy.
 */
export function chooseExpiredMedia({ manifest, now = new Date(), days = MEDIA_EXPIRY_DAYS }) {
  if (manifest?.version !== 1 || !manifest.objects || typeof manifest.objects !== 'object')
    throw new Error('media/manifest.json is not a version 1 manifest: choosing nothing');
  if (!Number.isInteger(days) || days < MEDIA_EXPIRY_DAYS)
    throw new Error(`days must be a whole number of at least ${MEDIA_EXPIRY_DAYS}`);
  const entries = Object.entries(manifest.objects);
  // A source that went back to an earlier content lists its newest copy under `previous` too.
  const newest = new Set(entries.map(([, e]) => e.backupKey));
  const expire = [];
  for (const [sourceKey, e] of entries) {
    const replacedBy = Date.parse(e.copiedAt);
    if (!(now.getTime() - replacedBy > days * DAY_MS)) continue;
    for (const backupKey of new Set(e.previous ?? []))
      if (!newest.has(backupKey) && backupKey.startsWith('media/objects/'))
        expire.push({ sourceKey, backupKey });
  }
  return expire;
}

/** The switch. While it is off `remove` is never called; no caller and no `remove` for R2 exist yet. */
export async function expireMedia({ chosen, remove, enabled = MEDIA_EXPIRY_ENABLED }) {
  if (enabled !== true) return { removed: 0, wouldRemove: chosen.length };
  for (const c of chosen) await remove(c.backupKey);
  return { removed: chosen.length, wouldRemove: chosen.length };
}
