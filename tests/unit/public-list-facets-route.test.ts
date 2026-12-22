/**
 * `GET /public/products?facets=0`: the flag reaches the service and keys its own cache entry. Without it the key and
 * the options are what they were, so an entry cached before the flag existed still answers.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const keys: string[] = [];
vi.mock('@api/utils/store-helpers', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getStoreIdFromRequest: async () => 's1',
}));
vi.mock('@api/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCached: async (key: string, _ttl: number, fill: () => Promise<unknown>) => {
    keys.push(key);
    return fill();
  },
}));
vi.mock('@api/lib/store-scoped-read', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readInStoreContext: async (_storeId: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/edge-gens', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  edgeGenValuesOf: () => undefined,
}));
vi.mock('@api/lib/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setEdgeCache: () => {},
}));

type Handler = (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>;
let handle: Handler;
let listPublic: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  const router = (await import('@api/routes/public.routes')).default as unknown as {
    stack: { route?: { path: string; stack: { handle: Handler }[] } }[];
  };
  handle = router.stack.find(l => l.route?.path === '/products')!.route!.stack.at(-1)!.handle;
}, 60_000);

// per test, not once: tests/setup.ts restores every spy after each test
beforeEach(async () => {
  const { ProductService } = await import('@api/services/product.service');
  const { featureService } = await import('@api/services/feature.service');
  listPublic = vi
    .spyOn(ProductService, 'listPublic')
    .mockResolvedValue({ products: [], facets: [], meta: {} } as never) as never;
  vi.spyOn(featureService, 'isFeatureEnabled').mockResolvedValue(false);
});

async function ask(query: Record<string, string>) {
  const failed = vi.fn();
  const json = vi.fn();
  await handle(
    { query, headers: {}, ip: '127.0.0.1', get: () => undefined, header: () => undefined },
    { json, setHeader: () => {}, vary: () => {} },
    failed
  );
  expect(failed).not.toHaveBeenCalled();
  expect(json).toHaveBeenCalledTimes(1);
  return { options: listPublic.mock.calls.at(-1)![1], key: keys.at(-1)! };
}

describe('GET /public/products: the facets flag', () => {
  it('facets=0 reaches the service and keys its own entry', async () => {
    const without = await ask({ featured: 'true', limit: '8', facets: '0' });
    const usual = await ask({ featured: 'true', limit: '8' });
    expect(without.options).toMatchObject({ withoutFacets: true });
    expect(without.key).not.toBe(usual.key);
  });
  it('without it, or with any other value, options and key are as before', async () => {
    const usual = await ask({ limit: '8' });
    const other = await ask({ limit: '8', facets: '1' });
    expect(usual.options.withoutFacets).toBeUndefined();
    expect(usual.key).not.toContain('withoutFacets');
    expect(other.key).toBe(usual.key);
  });
});
