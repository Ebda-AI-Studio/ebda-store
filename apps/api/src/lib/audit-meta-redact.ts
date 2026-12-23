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

/** D1 allows at most 32 arguments per SQL function call, so the paths are removed in nested calls of at most this many. */
const JSON_REMOVE_CHUNK = 30;

/** User erasure: direct identifiers go, before / after / reason / note stay (identifiers nested in before / after go). */
export const userErasureMetaSql = (column = 'meta'): string => {
  const paths = [
    ...DIRECT_IDENTIFIERS.map(k => `'$."${k}"'`),
    ...['before', 'after'].flatMap(w => DIRECT_IDENTIFIERS.map(k => `'$."${w}"."${k}"'`)),
  ];
  let sql = `"${column}"`;
  for (let i = 0; i < paths.length; i += JSON_REMOVE_CHUNK)
    sql = `json_remove(${sql}, ${paths.slice(i, i + JSON_REMOVE_CHUNK).join(', ')})`;
  return sql;
};
