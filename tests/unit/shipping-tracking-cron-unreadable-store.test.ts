/**
 * The tracking cron reads every store. One that cannot be read must not stop tracking for the others, and the operator
 * is told once.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ alert: vi.fn(async () => undefined) }));

vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeDb: async (storeId: string) => {
    if (storeId.startsWith('bad')) throw new Error('store unreachable');
    return {
      shipment: { findMany: async () => [{ id: `sh-${storeId}`, storeId, lastPolledAt: null }] },
    };
  },
}));
vi.mock('../../apps/api/src/lib/platform-directory', async importOriginal => ({
  ...(await importOriginal<object>()),
  platformDb: () => ({}),
}));
vi.mock('../../apps/api/src/services/platform/directory-d1', async importOriginal => ({
  ...(await importOriginal<object>()),
  listDirectoryStores: async () => ['bad-1', 's1', 'bad-2', 's2'].map(id => ({ id })),
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  runInStoreScope: (_id: string, fn: () => unknown) => fn(),
  acrossStoresFlat: async (
    fn: (id: string) => Promise<unknown[]>,
    o: {
      storeIds: string[];
      abortOnError?: boolean;
      onStoreError?: (id: string, err: unknown) => void;
    }
  ) => {
    const out: unknown[] = [];
    for (const id of o.storeIds) {
      try {
        out.push(...(await fn(id)));
      } catch (err) {
        if (o.abortOnError) throw err;
        o.onStoreError?.(id, err);
      }
    }
    return out;
  },
}));

import { shippingCarrierService } from '../../apps/api/src/services/shipping-carrier.service';

describe('tracking cron with stores it cannot read', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    h.alert.mockClear();
  });

  it('polls the others and raises one alert with the count', async () => {
    const update = vi
      .spyOn(shippingCarrierService, 'updateShipmentStatus')
      .mockResolvedValue(undefined as never);

    await shippingCarrierService.runTrackingCron();

    expect(update.mock.calls.map(c => c[0]).sort()).toEqual(['sh-s1', 'sh-s2']);
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.alert.mock.calls[0]).toMatchObject([
      { level: 'p1', body: expect.stringContaining('2 store(s)') },
    ]);
  });
});
