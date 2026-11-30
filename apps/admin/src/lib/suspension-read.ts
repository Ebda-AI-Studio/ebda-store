import { apiGetQuiet } from '@/lib/api';

export interface Suspension {
  kind: 'policy' | 'billing';
  reason: string | null;
  suspendedAt: string | null;
  appeal: { status: string; createdAt: string } | null;
}

type SuspensionReply = { suspended: false } | (Suspension & { suspended: true });

/**
 * Every admin page mounts AdminLayout (the route's loading.tsx skeleton and then the page), so the same read fired twice per
 * navigation. Share one read per store for a few seconds. Staleness class BOUNDED: the banner is informational (the API
 * enforces the suspension on every write itself); the residual window is SHARE_MS after a status flip made OUTSIDE this
 * tab. A flip made here (appeal filed, store suspended or reactivated) calls `invalidateSuspension`. Only a SUCCESSFUL answer
 * is cached: a failed read is dropped so the next mount asks again (never "not suspended" by default).
 */
const SHARE_MS = 10_000;
const reads = new Map<string, { at: number; p: Promise<Suspension | null> }>();

export function invalidateSuspension(storeId: string): void {
  reads.delete(storeId);
}

export function readSuspension(storeId: string): Promise<Suspension | null> {
  const hit = reads.get(storeId);
  if (hit && Date.now() - hit.at < SHARE_MS) return hit.p;
  const entry = {
    at: Date.now(),
    p: apiGetQuiet<SuspensionReply>(`/api/v1/stores/${storeId}/suspension`).then(r => {
      if (r.error || !r.data) {
        if (reads.get(storeId) === entry) reads.delete(storeId);
        return null;
      }
      return r.data.suspended ? r.data : null;
    }),
  };
  reads.set(storeId, entry);
  return entry.p;
}
