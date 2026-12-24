/**
 * GROUP-A-1222: the temporary push count in `search-log-purge-daily`. A shop that cannot be read must not hide the others,
 * and the count must never stop the purge.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  directoryFails: false,
  stores: {} as Record<string, { enabled: boolean[]; devices: number } | 'broken'>,
  order: [] as string[],
  info: [] as unknown[][],
}));

// The job's imports read `Prisma` and enums while loading, so the real module sits underneath the stand-ins.
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/database')>()),
  ...(await import('./helpers/database-mock')).databaseMock({}),
  storeDirectory: async () => {
    if (h.directoryFails) throw new Error('directory down');
    return Object.keys(h.stores).map(id => ({ id }));
  },
  withoutHiddenStores: (fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  runInStoreCtx: async (_id: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/lib/store-pg-gone', () => ({ storeHasNoDataHere: async () => false }));
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async (id: string) => {
    const s = h.stores[id];
    if (s === 'broken') throw new Error('unreadable');
    return {
      db: {
        notificationConfig: { findMany: async () => s.enabled.map(enabled => ({ enabled })) },
        pushSubscription: {
          count: async (a: { where: { audience: string } }) =>
            a.where.audience === 'storefront' ? s.devices : 99,
        },
      },
    };
  },
  storeMoney: async () => ({}),
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));
vi.mock('@api/lib/logger', () => ({
  default: {
    info: (...a: unknown[]) => h.info.push(a),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/services/auth.service', () => ({
  AuthService: {},
  eraseNeedsCrmReview: () => false,
}));
vi.mock('@api/services/search-log.service', () => ({
  SEARCH_LOG_RETENTION_DAYS: 90,
  purgeSearchLogAcrossStores: async () => (
    h.order.push('purge'),
    { purged: 5, failedStores: 0, skippedClosed: 0 }
  ),
}));
vi.mock('@api/services/catalogue-replace-backup.service', () => ({
  purgeReplaceBackupsAcrossStores: async () => (
    h.order.push('backups'),
    { purged: 0, failedStores: 0, skippedClosed: 0 }
  ),
}));
vi.mock('@api/services/ai-call-meter-rollup', () => ({
  rollUpAiCallMeter: async () => (
    h.order.push('meter'),
    { days: 0, rows: 0, deleted: 0, failedStores: 0 }
  ),
}));
vi.mock('@api/services/storage.service', () => ({ StorageService: {} }));
vi.mock('@api/lib/ai/instapay-receipt-reader', () => ({ readInstapayReceipt: vi.fn() }));

import { searchLogPurge } from '@api/lib/inngest/functions/data-retention';
import { countPushShoppersAcrossStores } from '@api/services/push-shopper-count';

const step = { run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };
const run = () =>
  (searchLogPurge as unknown as { handler: (a: unknown) => Promise<unknown> }).handler({
    event: { name: 'cron' },
    step,
  });

beforeEach(() => {
  h.directoryFails = false;
  h.order.length = 0;
  h.info.length = 0;
  h.stores = {
    on: { enabled: [true], devices: 3 },
    'on-empty': { enabled: [true], devices: 0 },
    off: { enabled: [true, false], devices: 7 },
    'no-row': { enabled: [], devices: 4 },
    bad: 'broken',
    'on-after-bad': { enabled: [true], devices: 2 },
  };
});

describe('push shopper count', () => {
  it('counts shops that are on, and says how many could not be read', async () => {
    expect(await countPushShoppersAcrossStores()).toEqual({
      shopsOn: 3,
      shopsWithDevices: 2,
      shopperDevices: 5,
      unreadShops: 1,
    });
  });

  it('the daily job logs the totals with no store id', async () => {
    await run();
    const line = h.info.find(a => a[1] === 'push-shopper-count: completed');
    expect(line?.[0]).toEqual({
      shopsOn: 3,
      shopsWithDevices: 2,
      shopperDevices: 5,
      unreadShops: 1,
    });
  });

  it('a count that fails never stops the purge or fails the run', async () => {
    h.directoryFails = true;
    await expect(run()).resolves.toEqual({
      purged: 5,
      replaceBackupsPurged: 0,
      meterRolledRows: 0,
    });
    expect(h.order).toEqual(['purge', 'backups', 'meter']);
  });
});
