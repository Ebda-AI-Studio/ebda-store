/**
 * `platform_audit_log.meta` is free JSON and can carry personal data (an e-mail, a phone, an ip, a name, a before/after profile diff, a
 * free-text reason). It is classified personal (erasure-classification.json) and these top-level keys are removed, by SQL
 * `json_remove`, when a store is purged (every row of the store). A USER erasure (rows the user acted on or was the target of) removes
 * the same keys EXCEPT before / after / reason / note (AUDIT-META-KEEP-1, Ahmad 2026-12-11: that is admin and billing audit evidence of
 * what changed and why, so it is kept); inside before / after only the direct identifiers (e-mail, phone, ip, name...) are removed.
 * What stays: the action, the target, the time and any other key (a plan code, a status, an id). Nested objects are removed whole when
 * they sit under one of these keys; a personal value under any OTHER key is not found here (known limit: new audit writers must not put
 * personal data in meta; the classification names the column personal so a reviewer is prompted).
 */
// pq-allow(unused-export): test seam, imported by tests/unit/audit-meta-redaction.test.ts
export const AUDIT_META_PII_KEYS = [
  'email',
  'phone',
  'mobile',
  'ip',
  'ipAddress',
  'ip_address',
  'userAgent',
  'user_agent',
  'name',
  'firstName',
  'lastName',
  'fullName',
  'address',
  'payer',
  'payerName',
  'before',
  'after',
  'reason',
  'note',
  'message',
] as const;

/** Audit evidence kept whole on a USER erasure (AUDIT-META-KEEP-1). */
const EVIDENCE_KEYS: readonly string[] = ['before', 'after', 'reason', 'note'];
const DIRECT_IDENTIFIERS = AUDIT_META_PII_KEYS.filter(k => !EVIDENCE_KEYS.includes(k));

/** Store purge: `json_remove(meta, '$."email"', ...)`: the expression only, apply it where `json_valid(meta)`. */
export const redactedMetaSql = (column = 'meta'): string =>
  `json_remove("${column}", ${AUDIT_META_PII_KEYS.map(k => `'$."${k}"'`).join(', ')})`;

/** The user-erasure rule for a row that is not written yet (services/audit-reapply.ts): same keys, on the plain details. */
export function redactErasedUserDetails(details: unknown): unknown {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
  const strip = (o: object) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !DIRECT_IDENTIFIERS.some(d => d === k)));
  const kept: Record<string, unknown> = strip(details);
  for (const k of ['before', 'after']) {
    const v = kept[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) kept[k] = strip(v);
  }
  return kept;
}

/** The keys under `details` where writers put the address of the person a row is about (auth, sign-up, lockout, admin, staff). */
const ADDRESS_KEYS = ['email', 'staffEmail', 'to'];

/**
 * The audit writer keeps the caller's fields under `details` (services/audit-sink.ts), where the top-level paths below do not look.
 * A field directly under `details` whose value is the erased person's OWN e-mail (bound as `?2`) goes: it is their user reference.
 * Another person's address and everything inside before / after / reason / note stay as written (AUDIT-META-KEEP-1).
 */
export const ownAddressMetaSql = (column = 'meta'): string =>
  `json_remove("${column}", ${ADDRESS_KEYS.map(
    k =>
      `CASE WHEN lower(json_extract("${column}", '$.details.${k}')) = lower(?2) THEN '$.details.${k}' ELSE '$."_none"' END`
  ).join(', ')})`;

/** Closing a shopper account does not remove these three: no recorded decision covers them. */
const NOT_CUT_FOR_SHOPPERS: readonly string[] = ['address', 'payer', 'message'];
const SHOPPER_IDENTIFIERS = DIRECT_IDENTIFIERS.filter(k => !NOT_CUT_FOR_SHOPPERS.includes(k));

/** D1 allows at most 32 arguments per SQL function call, so the paths are removed in nested calls of at most this many. */
const JSON_REMOVE_CHUNK = 30;

/**
 * A closed SHOPPER account in `platform_audit_log`, whose `meta` is `{ details, ipAddress, userAgent }`: identifiers leave
 * `details` (and its before / after); the address and browser go unless an admin acted as the shopper (`details.impersonatedBy`),
 * because they are then the admin's. `value` is a column or a parameter holding valid JSON.
 */
export const shopperPlatformMetaSql = (value: string): string => {
  const paths = ['', '."before"', '."after"'].flatMap(at =>
    SHOPPER_IDENTIFIERS.map(k => `'$."details"${at}."${k}"'`)
  );
  let sql = value;
  for (let i = 0; i < paths.length; i += JSON_REMOVE_CHUNK)
    sql = `json_remove(${sql}, ${paths.slice(i, i + JSON_REMOVE_CHUNK).join(', ')})`;
  return `(CASE WHEN json_extract(${value}, '$.details.impersonatedBy') IS NULL
    THEN json_remove(${sql}, '$.ipAddress', '$.userAgent') ELSE ${sql} END)`;
};

const removeSql = (column: string, paths: string[]): string => {
  let sql = `"${column}"`;
  for (let i = 0; i < paths.length; i += JSON_REMOVE_CHUNK)
    sql = `json_remove(${sql}, ${paths.slice(i, i + JSON_REMOVE_CHUNK).join(', ')})`;
  return sql;
};

/** User erasure: direct identifiers go, before / after / reason / note stay (identifiers nested in before / after go). */
export const userErasureMetaSql = (column = 'meta'): string =>
  removeSql(column, [
    ...DIRECT_IDENTIFIERS.map(k => `'$."${k}"'`),
    ...['before', 'after'].flatMap(w => DIRECT_IDENTIFIERS.map(k => `'$."${w}"."${k}"'`)),
  ]);

// PRIVACY-DELETE-1222 (row 3888): e-mail, phone, name, IP and browser. Not `to`: on a change line it says what happened.
const PERSON_KEYS = [
  'email',
  'staffEmail',
  'targetEmail',
  'phone',
  'mobile',
  'name',
  'firstName',
  'lastName',
  'fullName',
  'ip',
  'ipAddress',
  'ip_address',
  'userAgent',
  'user_agent',
];
const underDetails = ['$.details', '$.details.before', '$.details.after'].flatMap(at =>
  PERSON_KEYS.map(k => `'${at}.${k}'`)
);

/** A line ABOUT the erased person (they are its target): their identifiers go from details, its before and its after. */
export const aboutUserMetaSql = (column = 'meta'): string => removeSql(column, underDetails);

/** A sign-in or sign-up line with their address has nobody on it: the identifiers go from the whole line. */
export const nobodyLineMetaSql = (column = 'meta'): string =>
  removeSql(column, ["'$.ipAddress'", "'$.userAgent'", ...underDetails]);
