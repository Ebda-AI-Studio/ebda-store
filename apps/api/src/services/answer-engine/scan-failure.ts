/**
 * A citation scan that got no answer (row 486). The reason is built only from the kind of failure, a
 * status code and our own error code / error name: never a key, a prompt or the provider's text.
 */
import logger from '../../lib/logger';

export interface ScanFailure {
  kind: 'provider_error' | 'quota_cap_reached' | 'empty_answer' | 'write_failed' | 'scan_error';
  status?: number;
  code?: string;
  name?: string;
}

/** Outlives the week between two cron runs; the next good scan clears it sooner. */
const TTL_SECONDS = 8 * 24 * 60 * 60;
const key = (storeId: string) => `answer-engine:scan-failure:${storeId}`;

// An identifier, not a sentence: anything with a space or punctuation is dropped.
const identifier = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : undefined;

export function describeFailure(kind: ScanFailure['kind'], err?: unknown): ScanFailure {
  const e = (err ?? {}) as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    cause?: { status?: unknown };
  };
  // The upstream status first: the adapter's own 502 says nothing about the cause.
  const status = [e.cause?.status, e.status, e.statusCode].find(s => Number.isInteger(s));
  const code = identifier(e.code);
  const name = identifier(e.name);
  return {
    kind,
    ...(status !== undefined ? { status: status as number } : {}),
    ...(code ? { code } : {}),
    ...(name && name !== 'Error' ? { name } : {}),
  };
}

/** `provider_error http_403 GEMINI_API_ERROR` — for the alert. */
export function formatFailure(f: ScanFailure): string {
  return [f.kind, f.status ? `http_${f.status}` : '', f.code ?? f.name ?? '']
    .filter(Boolean)
    .join(' ');
}

/** Why a store's scan has no answer at all, or null when it has one (or had nothing to ask). */
export function scanFailureOf(
  results: Array<{ checks: number; failure?: ScanFailure }>
): ScanFailure | null {
  if (results.some(r => r.checks > 0)) return null;
  return results.find(r => r.failure)?.failure ?? null;
}

/** Keeps (or, with null, clears) the store's last failed scan. Best effort: it never fails a scan. */
export async function noteScanOutcome(storeId: string, failure: ScanFailure | null): Promise<void> {
  try {
    const { redis } = await import('../redis.service.js');
    if (failure) {
      await redis.set(key(storeId), { ...failure, at: new Date().toISOString() }, TTL_SECONDS);
    } else {
      await redis.delete(key(storeId));
    }
  } catch (err) {
    logger.warn({ err, storeId }, 'answer-engine scan: could not record the scan outcome');
  }
}

export async function readScanFailure(
  storeId: string
): Promise<(ScanFailure & { at: string }) | null> {
  try {
    const { redis } = await import('../redis.service.js');
    const stored = await redis.get<ScanFailure & { at: string }>(key(storeId), true);
    return stored ?? null;
  } catch (err) {
    logger.warn({ err, storeId }, 'answer-engine scan: could not read the last scan outcome');
    return null;
  }
}
