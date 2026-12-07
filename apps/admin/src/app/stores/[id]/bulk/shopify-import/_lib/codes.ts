/**
 * Every code this screen can be handed, grouped by where it appears. Each one has a plain sentence (what happened and what to do
 * next) under `bulk.shopifyImport.<group>.<code>` in BOTH message files; a test fails when one is missing. A code that is not
 * listed (or an internal one such as `stamp:...`) gets the GENERIC sentence, never the raw code.
 */

/** A request was refused (preview, start, cancel, publish, reads). */
// pq-allow(unused-export): imported by codes.test.ts, which fails when a code has no sentence
export const REQUEST_ERROR_CODES = [
  'SHOPIFY_INVALID_URL',
  'SHOPIFY_SELF_HOST',
  'SHOPIFY_SSRF_BLOCKED',
  'SHOPIFY_NOT_FOUND',
  'SHOPIFY_BLOCKED',
  'SHOPIFY_RATE_LIMITED',
  'SHOPIFY_PASSWORD_PROTECTED',
  'SHOPIFY_NOT_SHOPIFY',
  'SHOPIFY_BODY_TOO_LARGE',
  'SHOPIFY_SOURCE_ERROR',
  'SHOPIFY_IMPORT_BUSY',
  'SHOPIFY_IMPORT_DAILY_LIMIT',
  'RATE_LIMITED',
  'NOT_FOUND',
  'NOT_CANCELLABLE',
  'IMPORT_NOT_READY',
  'CURRENCY_NOT_ACKNOWLEDGED',
  'STOCK_NOT_ENTERED',
  'PLAN_LIMIT_REACHED',
  'VALIDATION_ERROR',
  'NETWORK_ERROR',
  'GENERIC',
] as const;

/** The whole import stopped or ended early (the job's `errorCode`). */
// pq-allow(unused-export): imported by codes.test.ts, which fails when a code has no sentence
export const JOB_ERROR_CODES = [
  'PRODUCT_CAP',
  'PLAN_LIMIT',
  'STORAGE_FULL',
  'BYTE_BUDGET',
  'STORE_NOT_ACTIVE',
  'RUN_CAP',
  'ENQUEUE_FAILED',
  'NOT_STARTED',
  'STUCK',
  'JOB_FAILED',
  'SOURCE_INVALID_URL',
  'SOURCE_SELF_HOST',
  'SOURCE_SSRF_BLOCKED',
  'SOURCE_NOT_FOUND',
  'SOURCE_BLOCKED',
  'SOURCE_PASSWORD_PROTECTED',
  'SOURCE_NOT_SHOPIFY',
  'SOURCE_BODY_TOO_LARGE',
  'SOURCE_SOURCE_ERROR',
  'GENERIC',
] as const;

/** One product was skipped or could not be saved (an item's `reasonCode`). */
// pq-allow(unused-export): imported by codes.test.ts, which fails when a code has no sentence
export const ITEM_REASON_CODES = [
  'SOURCE_INVALID',
  'NO_VARIANTS',
  'VARIANT_LIMIT',
  'PRICE_INVALID',
  'PRICE_NEGATIVE',
  'PRICE_AMBIGUOUS_DECIMALS',
  'PRICE_TOO_MANY_DECIMALS',
  'PRICE_REQUIRED',
  'ALREADY_IMPORTED',
  'PLAN_LIMIT',
  'SKU_CONFLICT',
  'CREATE_FAILED',
  'ABANDONED',
  'GENERIC',
] as const;

/** A draft with one of these is never published by "publish all": the merchant reviews it and publishes it by hand. */
export const INCOMPLETE_FLAGS = ['KEPT_CHANGED', 'KEPT_INCOMPLETE'] as const;

type Has = { has: (key: string) => boolean };

/** `group.CODE` when the code is a known one with a sentence, else `group.GENERIC`. */
export function codeKey(t: Has, group: string, code: string | null | undefined): string {
  // Only plain upper-case codes are looked up: internal ones (`stamp:1:2.3.4`) carry dots and colons and are never shown.
  return code && /^[A-Z_]+$/.test(code) && t.has(`${group}.${code}`)
    ? `${group}.${code}`
    : `${group}.GENERIC`;
}
