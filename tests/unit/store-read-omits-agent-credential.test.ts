/**
 * A wide store read must never carry the agent (MCP) write credential.
 *
 * `StoreCredential.agentApiKey` (formerly `Store.agentApiKey`) holds the AES-256-GCM ciphertext of the per-store agent
 * key. Prisma returns EVERY scalar column by default, so the three
 * `StoreService` reads that hand a whole Store row to a caller —
 * `GET /stores/:id`, the admin store list, and the slug read that also writes
 * the row into a 120s Redis cache — shipped the ciphertext to the browser the
 * moment the column was added. The parent PR (#1617) caught it in its
 * blast-radius sweep and added `omit: { agentApiKey: true }` at all three
 * boundaries; nothing then asserted it, so the next `include`/`select` refactor
 * could quietly put it back.
 *
 * This is the assertion. It reads the ARGUMENTS handed to Prisma rather than
 * the returned row, because a mocked client does not apply `omit` — and because
 * the argument is the thing that would be deleted. The end-to-end proof that
 * the live endpoint does not return it lives in
 * `tests/integration/mcp/agent-key-admin-api.test.ts`.
 *
 * `getBySlug` additionally writes its result to Redis, so a leak there is not
 * one response — it is a cached one, served to everyone for the TTL.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findUniqueMock, findManyMock, countMock, redisGetMock, redisSetMock, productCountMock } =
  vi.hoisted(() => ({
    productCountMock: vi.fn(async (_args: unknown) => 0),
    findUniqueMock: vi.fn(),
    findManyMock: vi.fn(),
    countMock: vi.fn(),
    redisGetMock: vi.fn(),
    redisSetMock: vi.fn(),
  }));

vi.mock('@ebda/database', () => ({
  prisma: {
    store: {
      findUnique: findUniqueMock,
      findMany: findManyMock,
      count: countMock,
      update: vi.fn(),
    },
  },
  Prisma: {},
  withMoneyTx: vi.fn(),
  // store payloads carry row counts, read inside the store's own scope (`withStore`): zero here.
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      // the transaction client is the same fake client, plus the zero counts
      ...(await import('@ebda/database')).prisma,
      product: { count: productCountMock },
      category: { count: async () => 0 },
      order: { count: async () => 0 },
    }),
  acrossStores: async (_fn: unknown, o?: { storeIds?: string[] }) =>
    (o?.storeIds ?? []).map(storeId => ({ storeId, value: { products: 0, orders: 0 } })),
}));
// slug -> id is the `ebda_store_id_by_slug` definer; the row is then read inside `withStore`.
vi.mock('../../apps/api/src/lib/definer', async importOriginal => ({
  ...(await importOriginal<typeof import('../../apps/api/src/lib/definer')>()),
  storeIdBySlug: vi.fn(async () => '11111111-1111-1111-1111-111111111111'),
}));
vi.mock('@ebda/shared', async importOriginal => ({
  // Keep the real region config (REGION is read at import time by api config/services).
  ...(await importOriginal<typeof import('@ebda/shared')>()),
  slugify: (s: string) => s,
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { delete: vi.fn(), get: redisGetMock, set: redisSetMock },
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateCached: vi.fn(),
  invalidateCachedPrefix: vi.fn(),
  memoryCache: { get: vi.fn(), set: vi.fn() },
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  cleanupRemovedImages: vi.fn(),
  deleteR2ObjectIfOrphan: vi.fn(),
}));
vi.mock('../../apps/api/src/services/accounting/account.service', () => ({
  seedCoaForStore: vi.fn(),
}));

import { ALL_STORES } from '../../apps/api/src/lib/store-owner';
import { StoreService } from '../../apps/api/src/services/store.service';

const STORE_ID = '11111111-1111-1111-1111-111111111111';
const STORE_ROW = { id: STORE_ID, slug: 'acme', name: 'Acme' };

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue(STORE_ROW);
  findManyMock.mockResolvedValue([STORE_ROW]);
  countMock.mockResolvedValue(1);
  // Force the DB path in getBySlug rather than a cache hit.
  redisGetMock.mockResolvedValue(null);
});

describe('StoreService never selects the StoreCredential row at a wide read', () => {
  // The credentials moved off `Store` into `StoreCredential`; the Prisma client
  // omits them from a plain Store read, so the guarantee is now the absence of
  // `credentials` / `agentApiKey` in the arguments of every wide read.
  const noCredentials = (call: unknown[]) => {
    const raw = JSON.stringify(call);
    expect(raw).not.toContain('credentials');
    expect(raw).not.toContain('agentApiKey"');
  };

  it('getById does not ask Prisma for the credential row', async () => {
    await StoreService.getById(STORE_ID);
    noCredentials(findUniqueMock.mock.calls[0]);
  });

  // Row 3304's class: the product count the store list (and the assistant's "my stores") shows leaves deleted products out.
  it('getById counts products without the deleted ones', async () => {
    await StoreService.getById(STORE_ID);
    expect(productCountMock).toHaveBeenCalledWith({
      where: { storeId: STORE_ID, deletedAt: null },
    });
  });

  it('list does not ask Prisma for the credential row', async () => {
    await StoreService.list({ ownerId: ALL_STORES });
    noCredentials(findManyMock.mock.calls[0]);
  });

  it('getBySlug does not ask for the credential row BEFORE writing the row to Redis', async () => {
    await StoreService.getBySlug('acme');
    noCredentials(findUniqueMock.mock.calls[0]);
    // Whatever was cached is what every subsequent reader gets for 120s.
    expect(redisSetMock).toHaveBeenCalled();
    expect(JSON.stringify(redisSetMock.mock.calls[0])).not.toContain('agentApiKey');
  });
});
