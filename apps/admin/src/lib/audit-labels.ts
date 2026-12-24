/**
 * Human labels for the super-admin audit viewer (STORE-QA-17). The API writes machine action keys
 * ("audit.platform_viewed", "STORE_ACCESS", "product.updated") and a `resourceType`; a reader must never see them raw.
 * The key is normalised once here and looked up in `audit.actionLabels.<key>` / `audit.entityLabels.<type>`;
 * an unknown key renders the generic "other" label (the raw key stays in the expandable details only).
 */
import { isErasedPerson } from '@ebda/shared';

function auditKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

interface Lookup {
  has: (key: string) => boolean;
  (key: string): string;
}

export function auditActionLabel(raw: string | null | undefined, t: Lookup): string {
  const k = auditKey(raw);
  return k && t.has(`actionLabels.${k}`) ? t(`actionLabels.${k}`) : t('actionOther');
}

/** "shipping_carrier_config.default_set" / "jumpBps" -> "Shipping carrier config default set" / "Jump bps": the last resort for a key with no label. */
// pq-allow(unused-export): the label tests read it directly (tests/unit/activity-log-labels.test.ts)
export function humanizeAuditKey(raw: string | null | undefined): string {
  const words = String(raw ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

/**
 * The store Activity log's action text: the shared `audit.actionLabels` map the platform log uses, and for a key that has no
 * label yet the words of the key itself (never the raw dotted/upper-case key, and never a vague "other" that hides what happened).
 */
export function activityActionLabel(raw: string | null | undefined, t: Lookup): string {
  const k = auditKey(raw);
  if (k && t.has(`actionLabels.${k}`)) return t(`actionLabels.${k}`);
  return humanizeAuditKey(raw) || t('actionOther');
}

/** The resource type of an activity row: the shared entity label, else the key's words. */
export function activityEntityLabel(raw: string | null | undefined, t: Lookup): string {
  const k = auditKey(raw);
  if (k && t.has(`entityLabels.${k}`)) return t(`entityLabels.${k}`);
  return humanizeAuditKey(raw) || t('entityOther');
}

/**
 * One "name: value" detail of an activity row in the reader's language. A detail with no label still shows, under its key's
 * words: a fact is never dropped from the log. Free text (a reason, a number) stays as written.
 */
export function activityDetail(
  key: string,
  value: string | number | boolean | null,
  t: Lookup
): string {
  const label = t.has(`detailLabels.${key}`)
    ? t(`detailLabels.${key}`)
    : humanizeAuditKey(key) || key;
  const raw = String(value);
  // a word can mean two things ("other" topic vs "other" refund method), so the field's own words win
  const known = /^[A-Za-z_-]+$/.test(raw)
    ? [`detailValuesBy.${key}.${raw}`, `detailValues.${raw}`].find(k => t.has(k))
    : undefined;
  return `${label}: ${known ? t(known) : raw}`;
}

export function auditEntityLabel(raw: string | null | undefined, t: Lookup): string {
  const k = auditKey(raw);
  return k && t.has(`entityLabels.${k}`) ? t(`entityLabels.${k}`) : t('entityOther');
}

/** Actor shown on a row: full name, else email, else null (the caller prints "System"). */
export function auditActorName(
  user: { firstName?: string | null; lastName?: string | null; email?: string | null } | null,
  erasedLabel = ''
): string | null {
  if (!user) return null;
  if (isErasedPerson(user)) return erasedLabel || null;
  const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
  return name || user.email || null;
}
