import { AppError } from '../../middleware/error-handler';
import logger from '../logger';

/**
 * True when a per-store job step failed because the store is gone for good: its storage was removed (410
 * STORE_STORAGE_REMOVED, a `pg` directory row on Workers) or it no longer exists (404 STORE_NOT_FOUND). A retry can never
 * make it come back, so a loop over stores SKIPS it with a log and carries on; every other error (503 unreadable
 * directory, a real failure) still throws so it retries and alerts. Production 2026-11-11: `billing-renewal-daily`
 * failed whole on one closed store.
 */
export function isStoreGoneError(err: unknown): boolean {
  return err instanceof AppError && (err.statusCode === 410 || err.statusCode === 404);
}

/**
 * True when a per-store call was refused because the store is CLOSED (Ruling NZ-D15): a deleted store keeps its Durable Object as a
 * retained legal record and every write entry point answers 410 STORE_CLOSED. A sweep over "every store, deleted ones included"
 * cannot write there, and no retry changes that, so it SKIPS the store (counted and logged, see `noteClosedStoreSkipped`) and
 * carries on. Deliberately narrower than `isStoreGoneError`: a 404 or any other 410 from a store the directory lists is a real
 * inconsistency and still fails the job. The closed-store wipe (NZ-D15B) owns retention for these stores.
 */
export function isStoreClosedError(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'STORE_CLOSED'
  );
}

/** The one log line for a closed store a sweep skipped (id only, never the error body). */
export function noteClosedStoreSkipped(job: string, storeId: string): void {
  logger.info({ job, storeId }, '[sweep] closed store skipped (retained record, nothing written)');
}
