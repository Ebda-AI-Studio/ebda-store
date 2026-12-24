/**
 * An erased shopper's name must leave the stored product page: the merchant / account route on the StoreDO purges that one
 * store, and a failed purge does not stop the erasure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  purge: vi.fn(),
  call: vi.fn(),
  eraseShopper: vi.fn(),
  scrub: vi.fn(),
  dropDeferred: { on: false },
}));

vi.mock('@api/lib/after-tenant-commit', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/lib/after-tenant-commit')>();
  return {
    ...actual,
    // `on` = a request whose transaction rolls back: deferred work is dropped, never run.
    deferAfterTenantCommit: (label: string, fn: () => Promise<unknown>) =>
      h.dropDeferred.on ? Promise.resolve() : actual.deferAfterTenantCommit(label, fn),
  };
});
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    setUserTokenVersion: vi.fn(async () => undefined),
    clearUserTokenVersion: vi.fn(async () => undefined),
  },
}));

vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateStoreProductCaches: h.purge,
}));
vi.mock('@api/lib/customer-auth', async importOriginal => ({
  ...(await importOriginal<object>()),
  customerAuthRoute: vi.fn(async () => ({
    kind: 'do',
    client: { storeId: 'store-1', call: h.call },
  })),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeRepo: vi.fn(async () => ({ money: { eraseShopper: h.eraseShopper } })),
  storeDb: vi.fn(async () => ({})),
}));
vi.mock('@api/services/shopper-push-ids', () => ({
  shopperOneSignalPlayerIds: vi.fn(async () => []),
}));
vi.mock('@api/lib/wa/buyer-key', async importOriginal => ({
  ...(await importOriginal<object>()),
  buyerKeyForErasure: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/customer-pg-scrub', () => ({ scrubOrEnqueue: h.scrub }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

import { AuthService } from '@api/services/auth.service';

const erased = {
  orderIds: [],
  buyerKeys: [],
  since: null,
  receiptIds: [],
  crmChecked: true,
  crmRowsScrubbed: 0,
  crmAmbiguous: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.purge.mockResolvedValue(undefined);
  h.eraseShopper.mockResolvedValue(erased);
  h.scrub.mockResolvedValue(undefined);
  h.dropDeferred.on = false;
  h.call.mockImplementation(async (method: string) =>
    method === 'getProfile'
      ? { id: 'u1', role: 'customer', email: 'a@b.co', phone: null, avatar: null }
      : { erased: true, tokenVersion: null }
  );
});

describe('erasing a StoreDO customer from the admin / account route', () => {
  const run = () => AuthService.eraseAccount('u1', { actorId: 'admin-1', storeHint: 'store-1' });

  it('purges that one store, after the store rows are erased', async () => {
    await run();
    expect(h.purge).toHaveBeenCalledExactlyOnceWith('store-1');
    expect(h.eraseShopper.mock.invocationCallOrder[0]).toBeLessThan(
      h.purge.mock.invocationCallOrder[0]!
    );
  });

  it('a purge that fails never stops the erasure', async () => {
    h.purge.mockRejectedValueOnce(new Error('cache down'));
    await expect(run()).resolves.toMatchObject({ crmChecked: true });
  });

  // The store half detaches the review and commits on its own, so the purge cannot wait for the steps after it.
  const identityDown = () =>
    h.call.mockImplementation(async (method: string) => {
      if (method === 'eraseCustomer') throw new Error('identity down');
      return method === 'getProfile'
        ? { id: 'u1', role: 'customer', email: 'a@b.co', phone: null, avatar: null }
        : { tokenVersion: 2 };
    });

  it('purges when the identity half then fails', async () => {
    identityDown();
    await expect(run()).rejects.toMatchObject({ code: 'ERASURE_INCOMPLETE' });
    expect(h.purge).toHaveBeenCalledExactlyOnceWith('store-1');
  });

  it('purges when a later step throws', async () => {
    h.scrub.mockRejectedValueOnce(new Error('queue down'));
    await expect(run()).rejects.toThrow('queue down');
    expect(h.purge).toHaveBeenCalledExactlyOnceWith('store-1');
  });

  it('purges even when the request then rolls back and drops its deferred work', async () => {
    h.dropDeferred.on = true;
    await run();
    expect(h.purge).toHaveBeenCalledExactlyOnceWith('store-1');
  });

  it('a repeat after a half-finished erasure succeeds and purges again', async () => {
    identityDown();
    await expect(run()).rejects.toMatchObject({ code: 'ERASURE_INCOMPLETE' });
    h.call.mockImplementation(async (method: string) =>
      method === 'getProfile'
        ? { id: 'u1', role: 'customer', email: 'a@b.co', phone: null, avatar: null }
        : { erased: true, tokenVersion: null }
    );
    await expect(run()).resolves.toMatchObject({ crmChecked: true });
    expect(h.purge.mock.calls).toEqual([['store-1'], ['store-1']]);
  });
});
