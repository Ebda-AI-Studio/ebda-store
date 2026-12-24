/**
 * Ruling ACCOUNT-CLOSE-2, the part that comes after main's legal-stop hold (LEGAL-STOP-1223): an owner may ASK to delete a store
 * WE suspended, the request is recorded and held, and only a super admin releases it (`POST /stores/:storeId/deletion/release`).
 *
 * The legal hold outranks the platform hold, in both directions:
 *   - a request made while shop deletion is on hold is a LEGAL hold, and the release route refuses it (DELETION_ON_LEGAL_HOLD),
 *   - the fence is not gated by the legal stop (it is a hardcoded true, and it is about shop deletion, not a login), but a
 *     re-activation releases only the account marker: a deletion waiting on the legal stop stays blocked.
 * The hold is read from the STORE, not from the request, every time it matters: a suspension we lift instead of releasing lets the
 * waiting request run, and a store we suspend during the 14 days holds a request made before it. Mutations: decide the hold from
 * `holdReason` alone -> "a suspension we lift" and "suspend during the 14 days" redden; drop the legal check in
 * `releaseHeldDeletion` -> "legal hold" reddens; record the hold without `holdReason` -> "held, then released" reddens; treat a
 * released request as still held -> "runs after the release" reddens.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ legal: false, claims: [] as string[], drops: [] as string[] }));

// the legal stop (LEGAL-STOP-1223) is a switch this suite flips; everything else is the real service
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => h.legal }));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
// the fence's platform D1, stood in for: the statements themselves are proved on workerd in account-closing-fence.test.ts
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => ({ PLATFORM_DB: {} }) }));
vi.mock('@ebda-src/repo', () => ({
  claimClosingMarker: vi.fn(async (_db: unknown, a: { key: string }) => {
    h.claims.push(a.key);
    return true;
  }),
  hasClosingMarker: vi.fn(async () => false),
  dropClosingMarker: vi.fn(async (_db: unknown, key: string) => {
    h.drops.push(key);
  }),
}));

import {
  previewStoreDeletion,
  scheduleStoreDeletion,
  executeStoreDeletion,
  releaseHeldDeletion,
  type DeletionDeps,
  type DeletionRequest,
  type ErasureMarker,
} from '@api/services/store-deletion.service';
import { claimAccountClosing, releaseAccountClosing } from '@api/lib/account-closing-fence';

const COOLING_OFF_MS = 14 * 86_400_000;
type DeletionStore = NonNullable<Awaited<ReturnType<DeletionDeps['loadStore']>>>;
const NOW = Date.parse('2026-11-14T10:00:00Z');
const OWNER = 'owner-1';
const ADMIN = 'admin-1';

function makeDeps(over: Partial<DeletionDeps> = {}, store?: Partial<DeletionStore>) {
  const state: { store: DeletionStore } = {
    store: {
      id: 'store-a',
      name: 'Shop A',
      slug: 'shop-a',
      ownerId: OWNER,
      heldByPlatform: false,
      deletionRequest: null,
      ...store,
    },
  };
  let now = NOW;
  let deleted = false;
  const markers = new Map<string, ErasureMarker>();
  const deps = {
    now: () => now,
    erasure: {
      begin: vi.fn(
        async (i: {
          storeId: string;
          requestId: string;
          requestedBy: string;
          storeName: string;
          slug: string;
        }) => {
          markers.set(i.storeId, { ...i, wasOnDo: true, state: 'pending', at: 'now' });
        }
      ),
      read: vi.fn(async (id: string) => markers.get(id) ?? null),
      deleteCommitted: vi.fn(async () => deleted),
      resume: vi.fn(async () => undefined),
      complete: vi.fn(async (m: ErasureMarker) => {
        markers.set(m.storeId, { ...m, state: 'complete', at: new Date(now).toISOString() });
      }),
      noteTail: vi.fn(async (m: ErasureMarker, tail: { recorded: boolean; told: boolean }) => {
        markers.set(m.storeId, { ...markers.get(m.storeId)!, tail });
      }),
      hasRecord: vi.fn(async () => false),
    },
    loadStore: vi.fn(async (id: string) =>
      id === state.store.id && !deleted ? { ...state.store } : null
    ),
    saveRequest: vi.fn(async (_id: string, r: DeletionRequest | null) => {
      state.store.deletionRequest = r;
    }),
    transition: vi.fn(
      async (_id: string, from: { id: string; state: string }, to: DeletionRequest) => {
        const cur = state.store.deletionRequest;
        if (!cur || cur.id !== from.id || cur.state !== from.state) return false;
        state.store.deletionRequest = to;
        return true;
      }
    ),
    moneyInFlight: vi.fn(async () => null as Record<string, number> | null),
    hasBilledSubscription: vi.fn(async () => false),
    isBillingParentWithSiblings: vi.fn(async () => false),
    deleteStore: vi.fn(async () => {
      deleted = true;
    }),
    erasureBlocked: vi.fn(async () => false),
    ownerEmail: vi.fn(async () => 'owner@example.com' as string | null),
    audit: vi.fn(async () => undefined),
    emit: vi.fn(async () => undefined),
    notifyOwner: vi.fn(async () => undefined),
    ...over,
  } satisfies DeletionDeps;
  return {
    deps,
    state,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function mintToken(deps: DeletionDeps, userId = OWNER, storeId = 'store-a') {
  const p = await previewStoreDeletion({ storeId, userId }, deps);
  if (!p.ok) throw new Error(`preview refused: ${p.reasons.map(r => r.code).join(',')}`);
  return p.confirmToken;
}

async function schedule(deps: DeletionDeps) {
  const confirmToken = await mintToken(deps);
  return scheduleStoreDeletion(
    { storeId: 'store-a', userId: OWNER, confirmToken, typedSlug: 'shop-a' },
    deps
  );
}

beforeEach(() => {
  h.legal = false;
  h.claims = [];
  h.drops = [];
});

describe('a store we suspended: the request is recorded and held, not refused', () => {
  it('the preview says it will be held instead of giving a date', async () => {
    const { deps } = makeDeps({}, { heldByPlatform: true });
    const p = await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.heldByPlatform).toBe(true);
  });

  it('the request is saved with holdReason platform, and the owner is told it was received', async () => {
    const { deps } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    expect(req.holdReason).toBe('platform');
    expect(req.heldAt).toBeUndefined();
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      'held',
      expect.objectContaining({ slug: 'shop-a' })
    );
  });

  it('it does not run on its own date: the run is blocked and nothing is deleted', async () => {
    const { deps, advance } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: req.id }, deps);
    expect(out.outcome).toBe('blocked');
    if (out.outcome === 'blocked') expect(out.reasons[0].code).toBe('STORE_SUSPENDED_BY_PLATFORM');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });

  it('a super admin releases it: a new request id, its own job, the same date', async () => {
    const { deps, state } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    const released = await releaseHeldDeletion(
      { storeId: 'store-a', userId: ADMIN, role: 'super_admin' },
      deps
    );
    expect(released.id).not.toBe(req.id);
    expect(released.releasedAt).toBeTruthy();
    expect(released.releasedBy).toBe(ADMIN);
    expect(released.executeAfter).toBe(req.executeAfter);
    expect(released.holdReason).toBeUndefined();
    expect(state.store.deletionRequest?.id).toBe(released.id);
    expect(deps.emit).toHaveBeenCalledWith(
      'store/deletion.scheduled',
      expect.objectContaining({ requestId: released.id }),
      undefined
    );
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_RELEASED' })
    );
  });

  it('and then it runs', async () => {
    const { deps, advance } = makeDeps({}, { heldByPlatform: true });
    await schedule(deps);
    const released = await releaseHeldDeletion(
      { storeId: 'store-a', userId: ADMIN, role: 'super_admin' },
      deps
    );
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: released.id }, deps);
    expect(out.outcome).toBe('executed');
    expect(deps.deleteStore).toHaveBeenCalled();
  });

  it('a suspension we lift instead of releasing lets the waiting request run on its own date', async () => {
    const { deps, state, advance } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    state.store.heldByPlatform = false; // we opened the store again: there is nothing left to approve
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: req.id }, deps);
    expect(out.outcome).toBe('executed');
    expect(deps.deleteStore).toHaveBeenCalled();
  });

  it('a store we suspend during the 14 days holds a request that was not held when it was made', async () => {
    const { deps, state, advance } = makeDeps();
    const req = await schedule(deps);
    expect(req.holdReason).toBeUndefined();
    state.store.heldByPlatform = true;
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: req.id }, deps);
    expect(out.outcome).toBe('blocked');
    if (out.outcome === 'blocked') expect(out.reasons[0].code).toBe('STORE_SUSPENDED_BY_PLATFORM');
    // and it is releasable, because the store is ours again
    const released = await releaseHeldDeletion(
      { storeId: 'store-a', userId: ADMIN, role: 'super_admin' },
      deps
    );
    expect(released.releasedAt).toBeTruthy();
  });

  it('there is nothing to release once we have opened the store again', async () => {
    const { deps, state } = makeDeps({}, { heldByPlatform: true });
    await schedule(deps);
    state.store.heldByPlatform = false;
    await expect(
      releaseHeldDeletion({ storeId: 'store-a', userId: ADMIN, role: 'super_admin' }, deps)
    ).rejects.toMatchObject({ code: 'DELETION_NOT_HELD' });
  });

  it('nobody but a super admin releases it', async () => {
    const { deps } = makeDeps({}, { heldByPlatform: true });
    await schedule(deps);
    await expect(
      releaseHeldDeletion({ storeId: 'store-a', userId: OWNER, role: 'store_admin' }, deps)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('with nothing scheduled there is nothing to release', async () => {
    const { deps } = makeDeps({}, { heldByPlatform: true });
    await expect(
      releaseHeldDeletion({ storeId: 'store-a', userId: ADMIN, role: 'super_admin' }, deps)
    ).rejects.toMatchObject({ code: 'NO_PENDING_DELETION' });
  });
});

describe('the legal hold (LEGAL-STOP-1223) outranks it', () => {
  it('a request made under the legal hold is a legal hold, even for a store we suspended', async () => {
    h.legal = true;
    const { deps } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    expect(req.holdReason).toBe('legal');
    expect(req.heldAt).toBeTruthy();
  });

  it('the release route refuses it: that is the operator’s decision, not a deletion release', async () => {
    h.legal = true;
    const { deps, state } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    await expect(
      releaseHeldDeletion({ storeId: 'store-a', userId: ADMIN, role: 'super_admin' }, deps)
    ).rejects.toMatchObject({ code: 'DELETION_ON_LEGAL_HOLD' });
    // and the stored request is untouched
    expect(state.store.deletionRequest?.id).toBe(req.id);
    expect(state.store.deletionRequest?.releasedAt).toBeUndefined();
  });

  it('a release that already happened does not carry the request past a legal hold set afterwards', async () => {
    const { deps, advance } = makeDeps({}, { heldByPlatform: true });
    await schedule(deps);
    const released = await releaseHeldDeletion(
      { storeId: 'store-a', userId: ADMIN, role: 'super_admin' },
      deps
    );
    h.legal = true;
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: released.id }, deps);
    expect(out.outcome).toBe('blocked');
    if (out.outcome === 'blocked') expect(out.reasons[0].code).toBe('STORE_DELETION_ON_HOLD');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
});

describe('the account-closing fence and the legal stop', () => {
  // LEGAL-STOP-1223 is a hardcoded `true` and it is about SHOP deletion, not about a login: the fence must keep working while it
  // is on, or no merchant could close an account at all until the operator lifts it.
  it('closes an account while the legal stop is on: the stop does not gate the fence', async () => {
    h.legal = true;
    expect(await claimAccountClosing(OWNER)).toBe(true);
    expect(h.claims).toEqual(['account_closing.owner-1']);
  });

  it('a re-activation releases the account marker and nothing else: a held deletion stays held', async () => {
    h.legal = true;
    const { deps, advance } = makeDeps({}, { heldByPlatform: true });
    const req = await schedule(deps);
    expect(req.holdReason).toBe('legal');
    await releaseAccountClosing(OWNER);
    expect(h.drops).toEqual(['account_closing.owner-1']);
    advance(COOLING_OFF_MS + 1000);
    const out = await executeStoreDeletion({ storeId: 'store-a', requestId: req.id }, deps);
    expect(out.outcome).toBe('blocked');
    if (out.outcome === 'blocked') expect(out.reasons[0].code).toBe('STORE_DELETION_ON_HOLD');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });

  it('with the stop off it claims and releases as usual', async () => {
    expect(await claimAccountClosing(OWNER)).toBe(true);
    expect(h.claims).toEqual(['account_closing.owner-1']);
    await releaseAccountClosing(OWNER);
    expect(h.drops).toEqual(['account_closing.owner-1']);
  });
});
