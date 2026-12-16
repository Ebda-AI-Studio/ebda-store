/**
 * The earn's `[earn-base:N]` bookkeeping tag must never leave the ledger through a read. Behavioural: every public read method
 * is called on a ledger row that HAS the tag and no output may contain it. The Durable Object reads (the repo layer, one
 * mapper) run on a real StoreDO schema; the Postgres reads (the service's one `cleanLedger`) run against a minimal fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqlite } from '../../packages/repo/test/diff-harness';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import {
  earnPointsFromPurchase,
  getTransactionHistory,
  listStoreTransactions,
} from '../../packages/repo/src/do/loyalty';

const TAG = '[earn-base:';

const pg = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@ebda/database', () => ({
  prisma: {
    loyaltyTransaction: {
      findMany: async () => pg.rows,
      count: async () => pg.rows.length,
    },
  },
  Prisma: {},
  LoyaltyTransactionType: {},
  withMoneyTx: () => undefined,
  withStore: () => undefined,
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeMoney: vi.fn(async () => null),
  storeUpdate: vi.fn(),
}));
vi.mock('@api/lib/store-customer', () => ({ assertStoreCustomer: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-read', () => ({ withStoreRead: vi.fn() }));
vi.mock('@api/lib/customer-directory', () => ({ customerRows: vi.fn(async () => []) }));
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => false }));
vi.mock('@api/services/feature.service', () => ({ featureService: { isFeatureEnabled: vi.fn() } }));
vi.mock('@api/middleware/error-handler', () => ({ AppError: class extends Error {} }));
vi.mock('@api/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const leaks = (v: unknown) => JSON.stringify(v).includes(TAG);

describe('Durable Object ledger reads', () => {
  function fixture() {
    const raw = openSqlite();
    const db = nodeSyncSql(raw);
    raw.exec(
      `INSERT INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES ('s1', 1, '{}')`
    );
    raw.exec(
      `INSERT INTO customers (id, store_id, first_name, last_name) VALUES ('c1', 's1', 'A', 'B')`
    );
    raw.exec(
      `INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address) VALUES ('o1', 's1', 'c1', 'N1', 100000, 106000, '{}', '{}')`
    );
    earnPointsFromPurchase(db, {
      storeId: 's1',
      customerId: 'c1',
      orderId: 'o1',
      featureEnabled: true,
    });
    const stored = raw
      .prepare(`SELECT description FROM loyalty_transactions WHERE type = 'earn_purchase'`)
      .get() as { description: string };
    return { db, stored };
  }

  it('the tag IS stored on the earn row, and no read method returns it', () => {
    const { db, stored } = fixture();
    expect(stored.description).toContain(TAG);
    const history = getTransactionHistory(db, { storeId: 's1', customerId: 'c1' });
    const log = listStoreTransactions(db, { storeId: 's1' });
    for (const out of [history, log]) {
      expect(out.transactions.length).toBeGreaterThan(0);
      expect(leaks(out)).toBe(false);
    }
    const earn = (out: typeof history) => out.transactions.find(t => t.type === 'earn_purchase');
    expect(earn(history)?.description).toMatch(/^Points earned from order \(1x multiplier\)$/);
    expect(earn(log)?.description).toBe(earn(history)?.description);
  });
});

describe('Postgres ledger reads (LoyaltyService)', () => {
  beforeEach(() => {
    pg.rows = [
      {
        id: 't1',
        storeId: 's1',
        customerId: 'c1',
        orderId: 'o1',
        type: 'earn_purchase',
        points: 1000,
        description: `Points earned from order (1x multiplier) ${TAG}100000]`,
        expiresAt: null,
        createdAt: new Date(),
        customer: { id: 'c1', firstName: 'A', lastName: 'B', email: 'a@b.c' },
        order: { id: 'o1', orderNumber: 'N1' },
      },
    ];
  });

  it('getTransactionHistory and listStoreTransactions return clean descriptions', async () => {
    const { LoyaltyService } = await import('@api/services/loyalty.service');
    const history = await LoyaltyService.getTransactionHistory('s1', 'c1');
    const log = await LoyaltyService.listStoreTransactions('s1', { page: 1, limit: 20 });
    expect(history.transactions).toHaveLength(1);
    expect(log.transactions).toHaveLength(1);
    expect(leaks(history)).toBe(false);
    expect(leaks(log)).toBe(false);
    expect(history.transactions[0]?.description).toBe('Points earned from order (1x multiplier)');
  });
});
