/**
 * SELF-SERVICE gap A11 (Task 5, store-lifecycle): an OWNER deletes their own store behind a confirm token + typed slug and a
 * 14-day cooling-off they can cancel, and exports every row of their store. Staff, other stores and replays are refused;
 * super_admin `DELETE /stores/:id` stays (support / test stores).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('@api/config', () => ({
  config: { encryptionKey: 'test-encryption-key-0123456789abcdef' },
}));
vi.mock('@api/services/redis.service', () => ({
  redis: { isAvailable: () => false, getClient: () => null },
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  previewStoreDeletion,
  scheduleStoreDeletion,
  cancelStoreDeletion,
  executeStoreDeletion,
  readDeletionStatus,
  releaseHeldDeletion,
  type DeletionDeps,
  type DeletionRequest,
  type ErasureMarker,
} from '@api/services/store-deletion.service';

const COOLING_OFF_MS = 14 * 86_400_000;
type DeletionStore = NonNullable<Awaited<ReturnType<DeletionDeps['loadStore']>>>;
const NOW = Date.parse('2026-11-14T10:00:00Z');
const OWNER = 'owner-1';

function makeDeps(over: Partial<DeletionDeps> = {}, store?: Partial<DeletionStore>) {
  const state: { store: DeletionStore } = {
    store: {
      id: 'store-a',
      name: 'Shop A',
      slug: 'shop-a',
      ownerId: OWNER,
      deletionRequest: null,
      ...store,
    },
  };
  let now = NOW;
  let deleted = false;
  // the durable erasure marker (platform D1 in production): begin before the delete, resume re-runs the steps, complete seals it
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
        markers.set(m.storeId, { ...m, state: 'complete' });
      }),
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
    suspendedByPlatform: vi.fn(async () => false),
    alertOps: vi.fn(async () => undefined),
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
  if (!p.ok) throw new Error('preview refused');
  return p.confirmToken;
}

describe('preview (guards with named reasons)', () => {
  it('owner of a clean store gets a token and the slug to type', async () => {
    const { deps } = makeDeps();
    const p = await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.slug).toBe('shop-a');
      expect(p.coolingOffDays).toBe(14);
      expect(p.confirmToken).toMatch(/\./);
    }
  });
  it('refuses with a named reason when money is in flight', async () => {
    const { deps } = makeDeps({ moneyInFlight: vi.fn(async () => ({ paidUndelivered: 2 })) });
    const p = await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons.map(r => r.code)).toEqual(['STORE_HAS_MONEY_IN_FLIGHT']);
  });
  it('refuses while the store subscription is still billed', async () => {
    const { deps } = makeDeps({ hasBilledSubscription: vi.fn(async () => true) });
    const p = await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons.map(r => r.code)).toEqual(['STORE_HAS_BILLED_SUBSCRIPTION']);
  });
  it('refuses the billing parent while the owner has other stores', async () => {
    const { deps } = makeDeps({ isBillingParentWithSiblings: vi.fn(async () => true) });
    const p = await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons.map(r => r.code)).toEqual(['STORE_IS_BILLING_PARENT']);
  });
  it('a staff member (not the owner) gets 403', async () => {
    const { deps } = makeDeps();
    await expect(
      previewStoreDeletion({ storeId: 'store-a', userId: 'staff-9' }, deps)
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('an unknown store is a 404', async () => {
    const { deps } = makeDeps();
    await expect(
      previewStoreDeletion({ storeId: 'nope', userId: OWNER }, deps)
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('schedule (confirm token + typed slug + 14-day cooling-off)', () => {
  it('schedules a pending request 14 days out, audits, emits and notifies once', async () => {
    const { deps, state } = makeDeps();
    const token = await mintToken(deps);
    const r = await scheduleStoreDeletion(
      { storeId: 'store-a', userId: OWNER, confirmToken: token, typedSlug: 'shop-a' },
      deps
    );
    expect(r.state).toBe('pending');
    expect(Date.parse(r.executeAfter) - NOW).toBe(COOLING_OFF_MS);
    expect(state.store.deletionRequest?.state).toBe('pending');
    expect(deps.deleteStore).not.toHaveBeenCalled();
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_SCHEDULED' })
    );
    expect(deps.emit).toHaveBeenCalledTimes(1);
    expect(deps.notifyOwner).toHaveBeenCalledTimes(1);
  });
  it('refuses a wrong typed slug and does not burn the token', async () => {
    const { deps } = makeDeps();
    const token = await mintToken(deps);
    await expect(
      scheduleStoreDeletion(
        { storeId: 'store-a', userId: OWNER, confirmToken: token, typedSlug: 'shop-b' },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'SLUG_MISMATCH' });
    const ok = await scheduleStoreDeletion(
      { storeId: 'store-a', userId: OWNER, confirmToken: token, typedSlug: 'shop-a' },
      deps
    );
    expect(ok.state).toBe('pending');
  });
  it('refuses a replayed token', async () => {
    const { deps } = makeDeps();
    const token = await mintToken(deps);
    const input = { storeId: 'store-a', userId: OWNER, confirmToken: token, typedSlug: 'shop-a' };
    await scheduleStoreDeletion(input, deps);
    await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    await expect(scheduleStoreDeletion(input, deps)).rejects.toMatchObject({
      statusCode: 400,
      code: 'CONFIRM_TOKEN_INVALID',
    });
  });
  it('refuses a garbage token and a token minted for another user', async () => {
    const { deps } = makeDeps();
    await expect(
      scheduleStoreDeletion(
        { storeId: 'store-a', userId: OWNER, confirmToken: 'x.y', typedSlug: 'shop-a' },
        deps
      )
    ).rejects.toMatchObject({ code: 'CONFIRM_TOKEN_INVALID' });
    const t = await mintToken(deps);
    const other = makeDeps({}, { ownerId: 'owner-2' });
    await expect(
      scheduleStoreDeletion(
        { storeId: 'store-a', userId: 'owner-2', confirmToken: t, typedSlug: 'shop-a' },
        other.deps
      )
    ).rejects.toMatchObject({ code: 'CONFIRM_TOKEN_INVALID' });
  });
  it('re-checks the guards at schedule time (money arrived after the preview)', async () => {
    const m = vi.fn(async () => null as Record<string, number> | null);
    const { deps } = makeDeps({ moneyInFlight: m });
    const token = await mintToken(deps);
    m.mockResolvedValue({ openReturns: 1 });
    await expect(
      scheduleStoreDeletion(
        { storeId: 'store-a', userId: OWNER, confirmToken: token, typedSlug: 'shop-a' },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'STORE_HAS_MONEY_IN_FLIGHT' });
    expect(deps.saveRequest).not.toHaveBeenCalled();
  });
  it('a staff member cannot schedule', async () => {
    const { deps } = makeDeps();
    const token = await mintToken(deps);
    await expect(
      scheduleStoreDeletion(
        { storeId: 'store-a', userId: 'staff-9', confirmToken: token, typedSlug: 'shop-a' },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('a second request while one is pending is a 409', async () => {
    const { deps } = makeDeps();
    await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(deps),
        typedSlug: 'shop-a',
      },
      deps
    );
    await expect(
      scheduleStoreDeletion(
        {
          storeId: 'store-a',
          userId: OWNER,
          confirmToken: await mintToken(deps),
          typedSlug: 'shop-a',
        },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'DELETION_ALREADY_SCHEDULED' });
  });
});

describe('cancel', () => {
  it('owner cancels inside the cooling-off; a second cancel is 409', async () => {
    const { deps, state } = makeDeps();
    await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(deps),
        typedSlug: 'shop-a',
      },
      deps
    );
    const r = await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(r.state).toBe('cancelled');
    expect(state.store.deletionRequest?.state).toBe('cancelled');
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_CANCELLED' })
    );
    await expect(
      cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps)
    ).rejects.toMatchObject({
      statusCode: 409,
    });
  });
  it('staff cannot cancel', async () => {
    const { deps } = makeDeps();
    await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(deps),
        typedSlug: 'shop-a',
      },
      deps
    );
    await expect(
      cancelStoreDeletion({ storeId: 'store-a', userId: 'staff-9' }, deps)
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('status read is owner-only', async () => {
    const { deps } = makeDeps();
    await expect(
      readDeletionStatus({ storeId: 'store-a', userId: 'staff-9' }, deps)
    ).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});

describe('execute (after the cooling-off)', () => {
  async function scheduled() {
    const h = makeDeps();
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    return { ...h, r };
  }
  it('does nothing before executeAfter', async () => {
    const { deps, r } = await scheduled();
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, deps);
    expect(o.outcome).toBe('not-due');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
  it('an unreadable executeAfter fails closed: the delete never runs on a date nobody can read', async () => {
    const { deps, r } = await scheduled();
    // the stored request is what the job reads back, so an unparsable date reaches this guard
    const stored = (await deps.loadStore('store-a'))!;
    await deps.transition(
      'store-a',
      { id: r.id, state: 'pending' },
      { ...stored.deletionRequest!, executeAfter: 'not-a-date' }
    );
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, deps);
    expect(o.outcome).toBe('not-due');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
  it('deletes exactly once after the window; a second run is a no-op', async () => {
    const { deps, advance, r } = await scheduled();
    advance(COOLING_OFF_MS + 1);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, deps)).outcome
    ).toBe('executed');
    expect(deps.deleteStore).toHaveBeenCalledTimes(1);
    expect(deps.deleteStore).toHaveBeenCalledWith('store-a', OWNER, r.id);
    // m1: the owner is told the store was deleted, on the address the identity service holds
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      'executed',
      expect.objectContaining({ to: 'owner@example.com', slug: 'shop-a' })
    );
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETED_BY_OWNER' })
    );
    const again = await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, deps);
    // the marker is sealed ONLY after every erasure step succeeded: a second run is "done", and never deletes again
    expect(again.outcome).toBe('done');
    expect(deps.deleteStore).toHaveBeenCalledTimes(1);
  });
  it('a cancelled request is never executed', async () => {
    const { deps, advance, r } = await scheduled();
    await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    advance(COOLING_OFF_MS + 1);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, deps)).outcome
    ).toBe('cancelled');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
  it('a stale request id (an older cancelled one) never deletes the newer request', async () => {
    const { deps, advance, r } = await scheduled();
    advance(COOLING_OFF_MS + 1);
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: 'some-other-id' }, deps);
    expect(o.outcome).toBe('stale');
    expect(r.id).not.toBe('some-other-id');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
  it('a guard that flipped during the window blocks the delete and keeps the request pending', async () => {
    const m = vi.fn(async () => null as Record<string, number> | null);
    const h = makeDeps({ moneyInFlight: m });
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    h.advance(COOLING_OFF_MS + 1);
    m.mockResolvedValue({ paidUndelivered: 1 });
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, h.deps);
    expect(o.outcome).toBe('blocked');
    expect(h.deps.deleteStore).not.toHaveBeenCalled();
    expect(h.state.store.deletionRequest?.state).toBe('pending');
    expect(h.state.store.deletionRequest?.lastBlock?.code).toBe('STORE_HAS_MONEY_IN_FLIGHT');
    m.mockResolvedValue(null);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, h.deps)).outcome
    ).toBe('executed');
  });
  it('a delete that throws leaves the request executing (the retry resumes and converges)', async () => {
    const del = vi.fn(async () => {
      throw new Error('boom');
    });
    const h = makeDeps({ deleteStore: del });
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    h.advance(COOLING_OFF_MS + 1);
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: r.id }, h.deps)
    ).rejects.toThrow('boom');
    expect(h.state.store.deletionRequest?.state).toBe('executing');
  });
});

/**
 * Ruling ACCOUNT-CLOSE-2. Mutations: drop the `heldByPlatform` check from `executeStoreDeletion` -> "suspended during the 14 days"
 * and "never erased without a release" redden; keep the old request id in `releaseHeldDeletion` -> "exactly one job" reddens.
 */
describe('platform suspension: the request is recorded, only a super admin lets it run', () => {
  const ROOT = { storeId: 'store-a', userId: 'root-1', role: 'super_admin' };
  const run = (deps: DeletionDeps, requestId: string) =>
    executeStoreDeletion({ storeId: 'store-a', requestId }, deps);
  async function asked(suspended: boolean) {
    const h = makeDeps();
    h.deps.suspendedByPlatform.mockResolvedValue(suspended);
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    return { ...h, r };
  }

  it('the owner of a suspended store can ask: recorded, ops alerted, and told that approval comes first', async () => {
    const { deps, state, r } = await asked(true);
    expect(state.store.deletionRequest).toMatchObject({ id: r.id, state: 'pending' });
    expect(deps.alertOps).toHaveBeenCalledWith({ storeId: 'store-a', requestId: r.id });
    expect(deps.notifyOwner).toHaveBeenCalledTimes(1);
    expect(deps.notifyOwner).toHaveBeenCalledWith('held', expect.anything());
    expect(await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps)).toMatchObject({
      ok: true,
      heldByPlatform: true,
    });
    expect(await readDeletionStatus({ storeId: 'store-a', userId: OWNER }, deps)).toMatchObject({
      heldByPlatform: true,
    });
  });
  it('is never erased without a release, however often the job looks', async () => {
    const { deps, state, advance, r } = await asked(true);
    for (let day = 0; day < 3; day++) {
      advance(COOLING_OFF_MS + 1);
      expect((await run(deps, r.id)).outcome).toBe('blocked');
    }
    expect(deps.erasure.begin).not.toHaveBeenCalled();
    expect(deps.deleteStore).not.toHaveBeenCalled();
    expect(state.store.deletionRequest).toMatchObject({
      state: 'pending',
      lastBlock: { code: 'STORE_SUSPENDED_BY_PLATFORM' },
    });
    // once when asked, once when the 14 days ended, not on every daily re-check
    expect(deps.alertOps).toHaveBeenCalledTimes(2);
  });
  it('a store suspended during the 14 days is not erased; it runs once the suspension is lifted', async () => {
    const { deps, advance, r } = await asked(false);
    expect(deps.alertOps).not.toHaveBeenCalled();
    advance(COOLING_OFF_MS + 1);
    deps.suspendedByPlatform.mockResolvedValue(true);
    expect((await run(deps, r.id)).outcome).toBe('blocked');
    expect(deps.deleteStore).not.toHaveBeenCalled();
    expect(deps.alertOps).toHaveBeenCalledTimes(1);
    deps.suspendedByPlatform.mockResolvedValue(false);
    expect((await run(deps, r.id)).outcome).toBe('executed');
  });
  it('a super admin releases it: exactly one job, on the date the owner was given, audited', async () => {
    const { deps, advance, r } = await asked(true);
    const released = await releaseHeldDeletion(ROOT, deps);
    expect(released).toMatchObject({
      state: 'pending',
      executeAfter: r.executeAfter,
      requestedBy: OWNER,
      releasedBy: 'root-1',
    });
    expect(released.id).not.toBe(r.id);
    expect(deps.emit).toHaveBeenLastCalledWith(
      'store/deletion.scheduled',
      expect.objectContaining({ requestId: released.id })
    );
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_RELEASED', userId: 'root-1' })
    );
    expect((await run(deps, released.id)).outcome).toBe('not-due');
    advance(COOLING_OFF_MS + 1);
    expect((await run(deps, r.id)).outcome).toBe('stale'); // the first job ends
    expect((await run(deps, released.id)).outcome).toBe('executed');
    expect(deps.deleteStore).toHaveBeenCalledTimes(1);
  });
  it('a release still leaves the other checks: money in flight blocks the released deletion', async () => {
    const { deps, advance } = await asked(true);
    const released = await releaseHeldDeletion(ROOT, deps);
    advance(COOLING_OFF_MS + 1);
    deps.moneyInFlight.mockResolvedValue({ paidUndelivered: 1 });
    expect((await run(deps, released.id)).outcome).toBe('blocked');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
  it('a release counts for one request: cancelled and asked again, it waits again', async () => {
    const { deps } = await asked(true);
    await releaseHeldDeletion(ROOT, deps);
    await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps);
    expect(await previewStoreDeletion({ storeId: 'store-a', userId: OWNER }, deps)).toMatchObject({
      heldByPlatform: true,
    });
  });
  it('the owner cannot release it, and there is nothing to release on a store that is not held', async () => {
    const held = await asked(true);
    await expect(
      releaseHeldDeletion({ storeId: 'store-a', userId: OWNER, role: 'store_admin' }, held.deps)
    ).rejects.toMatchObject({ statusCode: 403 });
    const plain = await asked(false);
    await expect(releaseHeldDeletion(ROOT, plain.deps)).rejects.toMatchObject({
      statusCode: 409,
      code: 'DELETION_NOT_HELD',
    });
  });
  it('a release keeps an unreadable date unreadable, so the run still refuses it', async () => {
    const { deps, state } = await asked(true);
    state.store.deletionRequest = { ...state.store.deletionRequest!, executeAfter: 'soon' };
    const released = await releaseHeldDeletion(ROOT, deps);
    expect((await run(deps, released.id)).outcome).toBe('not-due');
  });
  it('a suspension that cannot be read stops the run, it never deletes', async () => {
    const { deps, advance, r } = await asked(false);
    advance(COOLING_OFF_MS + 1);
    deps.suspendedByPlatform.mockRejectedValue(new Error('unreachable'));
    await expect(run(deps, r.id)).rejects.toThrow('unreachable');
    expect(deps.deleteStore).not.toHaveBeenCalled();
  });
});

describe('super_admin override stays', () => {
  it('DELETE /stores/:id is still super_admin only (support and test stores, no cooling-off)', () => {
    const src = readFileSync(
      path.join(__dirname, '../../apps/api/src/routes/store.routes.ts'),
      'utf8'
    );
    const at = src.indexOf("router.delete(\n  '/:id',");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 400)).toContain("authorize('super_admin')");
  });
});

describe('deletionRequest is a server-owned settings key', () => {
  it('a generic settings write can neither plant nor revert it', async () => {
    const { reservedSettingsKeys, mergeClientSettings } = await import('@ebda/shared');
    expect(reservedSettingsKeys({ deletionRequest: { state: 'cancelled' } })).toContain(
      'deletionRequest'
    );
    const kept = mergeClientSettings(
      { deletionRequest: { state: 'pending' } },
      { deletionRequest: { state: 'cancelled' }, other: 1 }
    );
    expect(kept.deletionRequest).toEqual({ state: 'pending' });
    expect(
      mergeClientSettings({}, { deletionRequest: { state: 'pending' } }).deletionRequest
    ).toBeUndefined();
  });
});

import { AppError } from '@api/middleware/error-handler';

describe('review findings (Opus review of #772)', () => {
  async function scheduledStore(over: Partial<DeletionDeps> = {}) {
    const h = makeDeps(over);
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    h.advance(COOLING_OFF_MS + 1);
    return { ...h, r };
  }
  const moneyError = () =>
    new AppError(409, 'STORE_HAS_MONEY_IN_FLIGHT', 'money in flight', {
      paidUndelivered: 1,
    } as never);

  it('F1: a money-in-flight 409 from the delete (Durable Object store) is BLOCKED, visible, audited, and the request stays pending', async () => {
    const del = vi.fn(async () => {
      throw moneyError();
    });
    const h = await scheduledStore({ deleteStore: del });
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('blocked');
    expect(h.state.store.deletionRequest?.state).toBe('pending');
    expect(h.state.store.deletionRequest?.lastBlock?.code).toBe('STORE_HAS_MONEY_IN_FLIGHT');
    expect(h.deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_BLOCKED' })
    );
    // later the money settles: the next daily run deletes
    del.mockImplementation(async () => undefined);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)).outcome
    ).toBe('executed');
  });

  it('F2: ownership transferred during the window voids the request; the new owner loses nothing', async () => {
    const h = await scheduledStore();
    h.state.store.ownerId = 'owner-B';
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('voided');
    expect(h.deps.deleteStore).not.toHaveBeenCalled();
    expect(h.state.store.deletionRequest?.state).toBe('cancelled');
    expect(h.deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_VOIDED_OWNER_CHANGED' })
    );
    // m1: the requester is emailed that the request was voided (not silently dropped)
    expect(h.deps.notifyOwner).toHaveBeenCalledWith(
      'voided',
      expect.objectContaining({ to: 'owner@example.com' })
    );
  });

  it('F3: a cancel that wins the compare-and-set before the claim stops the delete; a cancel during executing is refused', async () => {
    const h = await scheduledStore();
    // cancel lands after execute read `pending` but before it claims: the claim loses
    const realTransition = h.deps.transition;
    h.deps.transition = vi.fn(async (id, from, to) => {
      if (from.state === 'pending' && to.state === 'executing') {
        await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps);
      }
      return realTransition(id, from, to);
    });
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('cancelled');
    expect(h.deps.deleteStore).not.toHaveBeenCalled();
  });
  it('F3: cancel is refused while the deletion is executing', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const h = await scheduledStore({
      deleteStore: vi.fn(async () => {
        await gate;
      }),
    });
    const running = executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    await vi.waitFor(() => expect(h.state.store.deletionRequest?.state).toBe('executing'));
    await expect(
      cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps)
    ).rejects.toMatchObject({ statusCode: 409, code: 'DELETION_IN_PROGRESS' });
    release();
    expect((await running).outcome).toBe('executed');
  });
  it('F3: a cancel whose compare-and-set loses (the executor claimed first) is refused, not silently dropped', async () => {
    const h = await scheduledStore();
    h.deps.transition = vi.fn(async () => false);
    await expect(
      cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps)
    ).rejects.toMatchObject({ statusCode: 409, code: 'DELETION_IN_PROGRESS' });
    expect(h.deps.audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_CANCELLED' })
    );
  });
  it('F3: a crash mid-delete leaves `executing`; the retry resumes it and converges', async () => {
    const del = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const h = await scheduledStore({ deleteStore: del });
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow('boom');
    expect(['pending', 'executing']).toContain(h.state.store.deletionRequest?.state);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)).outcome
    ).toBe('executed');
  });

  it('F4: super_admin can read and cancel an owner pending deletion (audited); staff still cannot', async () => {
    const h = await scheduledStore();
    const st = await readDeletionStatus(
      { storeId: 'store-a', userId: 'root-1', role: 'super_admin' },
      h.deps
    );
    expect(st.request?.state).toBe('pending');
    expect(st.isOwner).toBe(false);
    const c = await cancelStoreDeletion(
      { storeId: 'store-a', userId: 'root-1', role: 'super_admin' },
      h.deps
    );
    expect(c.state).toBe('cancelled');
    expect(h.deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'STORE_DELETION_CANCELLED',
        userId: 'root-1',
        details: expect.objectContaining({ byRole: 'super_admin' }),
      })
    );
    await expect(
      readDeletionStatus({ storeId: 'store-a', userId: 'staff-9', role: 'store_admin' }, h.deps)
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('F4: super_admin still cannot SCHEDULE or preview for a store they do not own', async () => {
    const h = makeDeps();
    await expect(
      previewStoreDeletion(
        { storeId: 'store-a', userId: 'root-1', role: 'super_admin' } as never,
        h.deps
      )
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('blocker fixes (re-review of #772)', () => {
  async function scheduledStore(over: Partial<DeletionDeps> = {}) {
    const h = makeDeps(over);
    const r = await scheduleStoreDeletion(
      {
        storeId: 'store-a',
        userId: OWNER,
        confirmToken: await mintToken(h.deps),
        typedSlug: 'shop-a',
      },
      h.deps
    );
    h.advance(COOLING_OFF_MS + 1);
    return { ...h, r };
  }

  it('C2: FISCAL_ARCHIVE_FAILED (503) from the delete is a BLOCK, not a job failure', async () => {
    const del = vi.fn(async () => {
      throw new AppError(503, 'FISCAL_ARCHIVE_FAILED', 'archive failed');
    });
    const h = await scheduledStore({ deleteStore: del });
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('blocked');
    expect(h.state.store.deletionRequest?.state).toBe('pending');
    expect(h.state.store.deletionRequest?.lastBlock?.code).toBe('FISCAL_ARCHIVE_FAILED');
  });

  it('C2: recoverFailedExecution puts a stuck `executing` request back to pending with the reason; a moved-on request is left alone', async () => {
    const del = vi.fn(async () => {
      throw new Error('boom');
    });
    const h = await scheduledStore({ deleteStore: del });
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow('boom');
    expect(h.state.store.deletionRequest?.state).toBe('executing');
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'boom' },
        h.deps
      )
    ).toMatchObject({ recovered: true });
    expect(h.state.store.deletionRequest).toMatchObject({
      state: 'pending',
      lastBlock: { code: 'EXECUTION_FAILED', reason: 'boom' },
    });
    expect(h.deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_EXECUTION_FAILED' })
    );
    // pending again: nothing to recover, and the owner can cancel
    expect(
      await recoverFailedExecution({ storeId: 'store-a', requestId: h.r.id, reason: 'x' }, h.deps)
    ).toMatchObject({ recovered: false, retryScheduled: false });
    expect((await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps)).state).toBe(
      'cancelled'
    );
  });

  // #772 follow-up m1: a recovery used to put the request back to pending and stop there; no job was left to ever run it again.
  async function failExecuting(h: Awaited<ReturnType<typeof scheduledStore>>) {
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow('boom');
    expect(h.state.store.deletionRequest?.state).toBe('executing');
  }
  const boom = () =>
    vi.fn(async () => {
      throw new Error('boom');
    });

  it('m1: a recovery queues the execute event again for now + 1 day, so the retry really happens', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    await failExecuting(h);
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'boom' },
        h.deps
      )
    ).toEqual({ recovered: true, retryScheduled: true, exhausted: false, attempt: 1 });
    expect(h.deps.emit).toHaveBeenCalledWith(
      'store/deletion.scheduled',
      {
        storeId: 'store-a',
        requestId: h.r.id,
        executeAfter: new Date(h.deps.now() + 86_400_000).toISOString(),
        recovery: 1,
      },
      { id: `${h.r.id}:recovery:1` }
    );
    expect(h.state.store.deletionRequest?.recoveries).toBe(1);
  });

  it('review of #1437: the retry is queued BEFORE the request moves, under a fixed id, so the same failure delivered twice queues one retry', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    await failExecuting(h);
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    (h.deps.transition as ReturnType<typeof vi.fn>).mockClear();
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    // two deliveries of the same failure race: both read `executing`
    const results = await Promise.all([
      recoverFailedExecution({ storeId: 'store-a', requestId: h.r.id, reason: 'boom' }, h.deps),
      recoverFailedExecution({ storeId: 'store-a', requestId: h.r.id, reason: 'boom' }, h.deps),
    ]);
    const emit = h.deps.emit as ReturnType<typeof vi.fn>;
    const ids = emit.mock.calls.map(c => (c[2] as { id: string }).id);
    expect(new Set(ids)).toEqual(new Set([`${h.r.id}:recovery:1`]));
    // one transition wins; the loser reports nothing recovered (its event is the same id, so the queue drops it)
    expect(results.filter(r => r.recovered)).toHaveLength(1);
    expect(h.state.store.deletionRequest).toMatchObject({ state: 'pending', recoveries: 1 });
    // emit came first
    const transition = h.deps.transition as ReturnType<typeof vi.fn>;
    expect(emit.mock.invocationCallOrder[0]).toBeLessThan(transition.mock.invocationCallOrder[0]);
  });

  it('review of #1437: a run that died before it claimed the request (still pending, no job behind it) is re-queued too, once', async () => {
    const h = await scheduledStore();
    h.deps.moneyInFlight = vi.fn(async () => {
      throw new Error('db read failed');
    });
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow('db read failed');
    expect(h.state.store.deletionRequest?.state).toBe('pending');
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'db read failed' },
        h.deps
      )
    ).toEqual({ recovered: true, retryScheduled: true, exhausted: false, attempt: 1 });
    expect(h.state.store.deletionRequest).toMatchObject({
      state: 'pending',
      recoveries: 1,
      lastBlock: { code: 'EXECUTION_FAILED' },
    });
    // the same failure delivered again: already recovered, nothing new queued
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'db read failed' },
        h.deps
      )
    ).toMatchObject({ recovered: false, settled: true });
    expect(h.deps.emit).toHaveBeenCalledTimes(1);
  });

  it('review of #1437: a failed send still puts the request back to pending (the owner can cancel) and says the retry was not queued', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    await failExecuting(h);
    (h.deps.emit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('inngest down'));
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution({ storeId: 'store-a', requestId: h.r.id, reason: 'x' }, h.deps)
    ).toEqual({ recovered: true, retryScheduled: false, exhausted: false, attempt: 1 });
    expect(h.state.store.deletionRequest).toMatchObject({
      state: 'pending',
      lastBlock: { code: 'EXECUTION_FAILED' },
    });
    expect(h.deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'STORE_DELETION_EXECUTION_FAILED',
        details: expect.objectContaining({ retryScheduled: false }),
      })
    );
  });

  it('review of #1437: the owner cancels during the one-day wait, and the queued retry deletes nothing', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    await failExecuting(h);
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      (
        await recoverFailedExecution(
          { storeId: 'store-a', requestId: h.r.id, reason: 'boom' },
          h.deps
        )
      ).retryScheduled
    ).toBe(true);
    expect((await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps)).state).toBe(
      'cancelled'
    );
    const del = h.deps.deleteStore as ReturnType<typeof vi.fn>;
    del.mockClear();
    h.advance(86_400_000);
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('cancelled');
    expect(del).not.toHaveBeenCalled();
    expect(h.state.store.deletionRequest?.state).toBe('cancelled');
  });

  it('m1: five automatic retries, then the next failure queues nothing and says a person must act', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    const { recoverFailedExecution, MAX_EXECUTION_RECOVERIES } =
      await import('@api/services/store-deletion.service');
    expect(MAX_EXECUTION_RECOVERIES).toBe(5);
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    const results = [];
    for (let i = 0; i < 6; i++) {
      await failExecuting(h);
      // the run that died is the original event (no `recovery`), then each queued retry (it carries its attempt number)
      results.push(
        await recoverFailedExecution(
          { storeId: 'store-a', requestId: h.r.id, reason: 'boom', recovery: i || undefined },
          h.deps
        )
      );
    }
    expect(results.map(r => r.retryScheduled)).toEqual([true, true, true, true, true, false]);
    expect(results[5]).toEqual({
      recovered: true,
      retryScheduled: false,
      exhausted: true,
      attempt: 6,
    });
    expect(h.deps.emit).toHaveBeenCalledTimes(5);
    // still pending and cancellable: the owner is never stuck, and the request says a person has it (not "we retry tomorrow")
    expect(h.state.store.deletionRequest).toMatchObject({
      state: 'pending',
      lastBlock: { code: 'EXECUTION_EXHAUSTED' },
    });
    expect(h.deps.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'STORE_DELETION_RETRIES_EXHAUSTED' })
    );
    expect((await cancelStoreDeletion({ storeId: 'store-a', userId: OWNER }, h.deps)).state).toBe(
      'cancelled'
    );
  });

  it('m1: a re-queue that fails is reported (retryScheduled false), not hidden', async () => {
    const h = await scheduledStore({ deleteStore: boom() });
    await failExecuting(h);
    (h.deps.emit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('inngest down'));
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution({ storeId: 'store-a', requestId: h.r.id, reason: 'x' }, h.deps)
    ).toEqual({ recovered: true, retryScheduled: false, exhausted: false, attempt: 1 });
  });

  it('m1: the delete committed but an erasure step kept failing (store gone): the retry is queued, counted on the event, and the queued run resumes the erasure', async () => {
    const h = await scheduledStore();
    const commit = h.deps.deleteStore;
    h.deps.deleteStore = vi.fn(async (id: string, actor: string, req: string) => {
      await commit(id, actor, req);
      throw new Error('erasure step failed');
    });
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow('erasure step failed');
    expect(await h.deps.loadStore('store-a')).toBeNull();
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'erasure', recovery: 2 },
        h.deps
      )
    ).toEqual({ recovered: true, retryScheduled: true, exhausted: false, attempt: 3 });
    expect(h.deps.emit).toHaveBeenCalledWith(
      'store/deletion.scheduled',
      expect.objectContaining({ requestId: h.r.id, recovery: 3 }),
      { id: `${h.r.id}:recovery:3` }
    );
    // the automatic re-run of a committed deletion leaves an audit row (the store row is gone: no FK)
    expect(h.deps.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'STORE_ERASURE_RETRY_QUEUED',
        storeId: 'store-a',
        storeGone: true,
        details: expect.objectContaining({ requestId: h.r.id, attempt: 3, retryScheduled: true }),
      })
    );
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'erasure', recovery: 5 },
        h.deps
      )
    ).toMatchObject({ recovered: true, retryScheduled: false, exhausted: true });
    expect(h.deps.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'STORE_ERASURE_RETRIES_EXHAUSTED', storeGone: true })
    );
    // the queued run finds the pending marker and finishes the erasure
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)).outcome
    ).toBe('executed');
    expect(h.deps.erasure.resume).toHaveBeenCalled();
    // sealed: nothing left to recover
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: h.r.id, reason: 'late' },
        h.deps
      )
    ).toMatchObject({ recovered: false });
  });

  it('m1: a gone store whose marker names ANOTHER request is not this one to retry', async () => {
    const h = await scheduledStore();
    const commit = h.deps.deleteStore;
    h.deps.deleteStore = vi.fn(async (id: string, actor: string, req: string) => {
      await commit(id, actor, req);
      throw new Error('erasure step failed');
    });
    await expect(
      executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)
    ).rejects.toThrow();
    (h.deps.emit as ReturnType<typeof vi.fn>).mockClear();
    const { recoverFailedExecution } = await import('@api/services/store-deletion.service');
    expect(
      await recoverFailedExecution(
        { storeId: 'store-a', requestId: 'other-request', reason: 'x' },
        h.deps
      )
    ).toMatchObject({ recovered: false, retryScheduled: false });
    expect(h.deps.emit).not.toHaveBeenCalled();
  });

  it('M4: the event is sent BEFORE the request is saved, so a failed send leaves nothing pending and the retry is not a 409', async () => {
    const emit = vi.fn(async () => {
      throw new Error('inngest down');
    });
    const h = makeDeps({ emit });
    const input = async () => ({
      storeId: 'store-a',
      userId: OWNER,
      confirmToken: await mintToken(h.deps),
      typedSlug: 'shop-a',
    });
    await expect(scheduleStoreDeletion(await input(), h.deps)).rejects.toThrow('inngest down');
    expect(h.state.store.deletionRequest).toBeNull();
    expect(h.deps.saveRequest).not.toHaveBeenCalled();
    emit.mockImplementation(async () => undefined);
    expect((await scheduleStoreDeletion(await input(), h.deps)).state).toBe('pending');
  });

  it('M5 (Ruling DEL-FLAG-1): with the erasure flag off a Durable Object store is refused at preview, schedule and execution, never deleted', async () => {
    const blocked = vi.fn(async () => true);
    const p = await previewStoreDeletion(
      { storeId: 'store-a', userId: OWNER },
      makeDeps({ erasureBlocked: blocked }).deps
    );
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons[0].code).toBe('ERASURE_NOT_ENABLED');
    // flag on at schedule time, off again at execution (an operator turned it off): the delete does not run
    const flag = vi.fn(async () => false);
    const h = await scheduledStore({ erasureBlocked: flag });
    flag.mockResolvedValue(true);
    const o = await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps);
    expect(o.outcome).toBe('blocked');
    expect(h.deps.deleteStore).not.toHaveBeenCalled();
    expect(h.state.store.deletionRequest?.lastBlock?.code).toBe('ERASURE_NOT_ENABLED');
    flag.mockResolvedValue(false);
    expect(
      (await executeStoreDeletion({ storeId: 'store-a', requestId: h.r.id }, h.deps)).outcome
    ).toBe('executed');
  });
});
