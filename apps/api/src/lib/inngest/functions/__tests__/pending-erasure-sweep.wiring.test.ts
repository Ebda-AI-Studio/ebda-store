// The cron's wiring: it must lock a still-active shopper (lockStuckShopper) and replay with the open-order refusal ON.
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({
  eraseAccount: vi.fn(async () => ({})),
  lockStuckShopper: vi.fn(async () => undefined),
  sweepDeps: null as null | Record<string, (...a: never[]) => Promise<unknown>>,
}));

vi.mock('../../client', () => ({
  inngest: {
    createFunction: (cfg: { id: string }, handler: unknown) => ({ id: cfg.id, handler }),
  },
}));
vi.mock('../../../../services/pending-erasure-sweep', () => ({
  sweepPendingErasures: async (deps: never) => {
    h.sweepDeps = deps;
    return {};
  },
}));
vi.mock('../../../../services/auth.service', () => ({
  AuthService: { eraseAccount: h.eraseAccount, lockStuckShopper: h.lockStuckShopper },
  eraseNeedsCrmReview: vi.fn(),
}));
vi.mock('../../../customer-auth', () => ({ customerAuthRoute: vi.fn() }));
vi.mock('../../../store-backend', () => ({ doStoreIdList: vi.fn(async () => []) }));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prisma: {},
  withStore: vi.fn(),
  acrossStores: vi.fn(),
  acrossStoresFlat: vi.fn(),
}));
vi.mock('../../../jobs/store-scope', () => ({ acrossOpts: vi.fn(), alarmStoreId: vi.fn() }));
vi.mock('../../../repo-factory', () => ({ storeMoney: vi.fn(), storeRepo: vi.fn() }));
vi.mock('../../../postgres-present', () => ({ postgresRemovedOnThisWorker: vi.fn() }));
vi.mock('../../../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../../../middleware/security', async () => ({
  ...(await import('../../../../middleware/__tests__/open-limiters.js')).openLimiters,
  auditLog: vi.fn(),
}));
vi.mock('../../../../services/search-log.service', () => ({
  purgeSearchLogAcrossStores: vi.fn(),
  SEARCH_LOG_RETENTION_DAYS: 90,
}));
vi.mock('../../../../services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: {},
}));

import { pendingErasureSweep } from '../data-retention';

describe('pendingErasureSweep wiring', () => {
  it('locks via lockStuckShopper and erases with refuseOpen: true as the system actor', async () => {
    const job = pendingErasureSweep as unknown as {
      handler: (a: { step: { run: (n: string, f: () => unknown) => unknown } }) => Promise<unknown>;
    };
    await job.handler({ step: { run: (_n, f) => f() } });
    const deps = h.sweepDeps!;
    await deps.lock('s1' as never, 'u1' as never);
    expect(h.lockStuckShopper).toHaveBeenCalledWith('u1', 's1');
    await deps.erase('s1' as never, 'u1' as never);
    expect(h.eraseAccount).toHaveBeenCalledWith('u1', {
      actorId: 'system',
      storeHint: 's1',
      refuseOpen: true,
    });
  });
});
