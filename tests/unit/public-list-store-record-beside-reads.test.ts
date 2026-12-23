/**
 * A product list fill on a Durable Object store: the rows, the count, the filter options and (on request) the two price
 * maxima go out as ONE `query` call, and the small store record put on each row (its own call) starts beside them.
 *
 * Runs the real `ProductService.listPublic` on the StoreDO schema (node:sqlite through prisma-lite) behind the real DO client
 * over the real coalescing transport. Harness: pdp-detail-reads-batched.test.ts.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { openSqlite, insertSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { createDoClient } from '../../packages/repo/src/rpc/client';
import { runReads } from '../../packages/repo/src/rpc/reads';
import { encodeRpc, decodeRpc } from '../../packages/repo/src/rpc/codec';

const STORE = '11111111-1111-4111-8111-111111111111';
const db = openSqlite();
const lite = createPrismaLite(META, nodeSqlRunner(db), 'store-do', { unscoped: true }) as never;
const h = vi.hoisted(() => {
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  return { rpcs: [] as string[][], storeAsked: 0, held, release: () => release() };
});

vi.mock('../../apps/api/src/lib/repo-factory', async () => {
  const { coalesceReads } = await vi.importActual<
    typeof import('../../apps/api/src/lib/repo-factory')
  >('../../apps/api/src/lib/repo-factory');
  const send = coalesceReads(
    async queries => {
      h.rpcs.push((queries as Array<{ model: string }>).map(q => q.model));
      await h.held;
      return runReads(lite, queries as never) as never;
    },
    encodeRpc,
    decodeRpc
  );
  const client = createDoClient(send as never) as unknown as Record<string, unknown>;
  // the D1 `Store` record is not in the DO schema: answer it here
  const withStore = new Proxy(client, {
    get: (t, prop) =>
      prop === 'store'
        ? {
            findUnique: async () => {
              h.storeAsked += 1;
              return { id: STORE, name: 'One', slug: 'one' };
            },
          }
        : t[prop as string],
  });
  return {
    storeDb: async () => withStore,
    storeWriter: async () => withStore,
    storeStock: async () => null,
    storeRepo: async () => ({ backend: 'do', db: withStore }),
  };
});
vi.mock('../../apps/api/src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => false },
}));

const { ProductService } = await import('../../apps/api/src/services/product.service');

beforeAll(() => {
  db.exec('PRAGMA foreign_keys = OFF');
  const T0 = new Date('2026-12-01T10:00:00.000Z');
  insertSqlite(db, 'Product', [
    {
      id: 'p-1',
      storeId: STORE,
      name: 'Scarf',
      slug: 'scarf',
      price: 25000,
      status: 'active',
      inventory: 9,
      createdAt: T0,
      updatedAt: T0,
    },
  ]);
});

describe('public product list reads', () => {
  it('sends the list reads as one call and asks for the store record while it is out', async () => {
    const list = ProductService.listPublic(STORE, { withPriceMax: true });
    await vi.waitFor(() => expect(h.storeAsked).toBe(1), { timeout: 2000 });
    await vi.waitFor(() => expect(h.rpcs.length).toBeGreaterThan(0), { timeout: 2000 });
    h.release();
    const result = await list;
    expect([...h.rpcs[0]].sort()).toEqual(
      ['Product', 'Product', 'Product', 'ProductOption', 'ProductVariant'].sort()
    );
    expect((result.products[0] as { store?: unknown }).store).toEqual({
      id: STORE,
      name: 'One',
      slug: 'one',
    });
    expect(h.storeAsked).toBe(1);
  });
});
