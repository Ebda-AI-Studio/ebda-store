/** The monthly erasure of deleted accounts reports what still waits, also when a store cannot be counted. */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  alerts: [] as Array<{ body: string; context?: Record<string, unknown> }>,
}));

vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    defaultStoreIds: [],
    prisma: {},
    extra: { Prisma: { DbNull: null } },
  })
);
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => true }));
vi.mock('@api/lib/store-backend', () => ({ doStoreIdList: async () => ['a', 'broken', 'moved'] }));
vi.mock('@api/lib/customer-auth', () => ({
  CUSTOMER_ACCOUNTS_NOT_MOVED: 'CUSTOMER_ACCOUNTS_NOT_MOVED',
  customerAuthRoute: async (storeId: string) => ({
    kind: 'do',
    client: {
      call: async (op: string) => {
        if (op === 'expiredDeleted') return [];
        if (storeId === 'broken') throw new Error('store does not answer');
        if (storeId === 'moved')
          throw Object.assign(new Error('not moved'), { code: 'CUSTOMER_ACCOUNTS_NOT_MOVED' });
        return 7;
      },
    },
  }),
}));
// one candidate that fails, so the job runs to its end
vi.mock('@api/services/auth.service', () => ({
  AuthService: {
    eraseAccount: async () => {
      throw new Error('erase failed');
    },
  },
  eraseNeedsCrmReview: () => false,
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: async (a: never) => void h.alerts.push(a),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeRepo: vi.fn(), storeMoney: vi.fn() }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));
vi.mock('@api/services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: {},
}));
vi.mock('@api/services/search-log.service', () => ({
  SEARCH_LOG_RETENTION_DAYS: 90,
  purgeSearchLogAcrossStores: vi.fn(),
}));
vi.mock('@api/services/catalogue-replace-backup.service', () => ({
  purgeReplaceBackupsAcrossStores: vi.fn(),
}));
vi.mock('@api/services/ai-call-meter-rollup', () => ({ rollUpAiCallMeter: vi.fn() }));

import { softDeletedUserAnonymize } from '@api/lib/inngest/functions/data-retention';

const job = softDeletedUserAnonymize as unknown as {
  handler: (a: unknown) => Promise<Record<string, unknown>>;
};
const run = () =>
  job.handler({
    event: { name: 'inngest/scheduled.timer', data: {} },
    step: {
      run: async (id: string, fn: () => unknown) =>
        id === 'find-candidates' ? [{ id: 'u1', storeId: 'a' }] : fn(),
    },
  });

describe('the monthly erasure report', () => {
  it('still goes out when one store cannot be counted, and says the count is incomplete', async () => {
    await expect(run()).resolves.toMatchObject({
      failed: 1,
      waiting: 7,
      incomplete: true,
      unreadStores: 1,
    });
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]!.body).toContain('7 still wait');
    expect(h.alerts[0]!.body).toContain('incomplete');
  });
});
