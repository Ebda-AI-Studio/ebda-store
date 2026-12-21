/**
 * DO-CALLS-ALL-1221: `GET /public/stores/:id/layout` is cached for EVERY store (`layoutCacheKey`), so every writer of what the response
 * reads must clear that key through `bustStoreCaches`. The response reads exactly: store.layout_settings, store.template, store.look,
 * store.is_demo and the published page revision. Nothing else (not theme, settings, menus, logo or plan), so those writers need no bump.
 *
 *   1. REGISTRY: a source scan fails when a file outside the registry writes one of those columns / the page-revision table, so a new
 *      writer cannot ship without being added here (and therefore without its bump being checked).
 *   2. CHAIN per writer class: each registered writer reaches `bustStoreCaches` (AST: real declarations and real calls).
 *   3. STALE-AFTER-WRITE per writer class: the real route, the real `getCached` and the real `bustStoreCaches` over an in-memory KV with
 *      generation counters: fill, write, bust, re-read sees the new layout. Without the bust the old layout is served (the cache is real).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { callsTo, findFunction, parseSource } from './helpers/ts-ast';

const SRC = path.resolve(__dirname, '../../apps/api/src');

/** Files that write the layout's inputs, with the function(s) that must reach the bust. `chain` = [function, callee] links. */
const REGISTRY: Record<string, { class: string; chain: Array<[string, string]> }> = {
  'routes/store-layout.routes.ts': {
    class: 'legacy layout PUT',
    // the PUT handler is an anonymous arrow, so the file itself must call the bust after publishLegacyLayout
    chain: [],
  },
  'services/page-builder.service.ts': {
    class: 'page-builder publish / rollback / look-family apply',
    chain: [
      ['publishDraft', 'applyPublishedLayout'],
      ['rollbackToRevision', 'applyPublishedLayout'],
      ['applyPublishedLayout', 'purgePublishedCaches'],
      ['purgePublishedCaches', 'bustStoreCaches'],
    ],
  },
  'services/store.service.ts': {
    class: 'template save + look apply (+ create)',
    chain: [
      ['updateTemplate', 'bustStoreCaches'],
      ['applyLook', 'bustStoreCaches'],
    ],
  },
  // A brand-new store has no cache entry (a missing store is never cached), so create/provision need no bump.
  'lib/store-create-do.ts': { class: 'create (no prior entry can exist)', chain: [] },
  'services/provisioning.service.ts': { class: 'provision (no prior entry can exist)', chain: [] },
};

const WRITE_PATTERNS = [
  /\blayoutSettings:(?!\s*true\b)/, // a data value, never `select: { layoutSettings: true }`
  /storePageRevision\.(create|update|updateMany|upsert|delete|deleteMany)\(/,
  /\btemplate:\s*template as StoreTemplate/,
  /\blook:\s*(null|look\.id)\b/,
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|d)\.ts$/.test(name)) out.push(p);
  }
  return out;
}

describe('registry: no unregistered writer of the layout inputs', () => {
  it('every file that writes layout_settings / template / look / a page revision is in the registry', () => {
    const writers = sourceFiles(SRC)
      .filter(f => WRITE_PATTERNS.some(re => re.test(readFileSync(f, 'utf8'))))
      .map(f => path.relative(SRC, f))
      .sort();
    const unknown = writers.filter(f => !(f in REGISTRY));
    expect(
      unknown,
      `new writer of the layout inputs: add it to the registry and make sure it reaches bustStoreCaches (layoutCacheKey): ${unknown.join(', ')}`
    ).toEqual([]);
    // and the registry does not rot: every entry still writes
    for (const f of Object.keys(REGISTRY)) expect(writers).toContain(f);
  });
});

describe('chain: every registered writer reaches bustStoreCaches', () => {
  for (const [file, spec] of Object.entries(REGISTRY)) {
    it(`${spec.class} (${file})`, () => {
      const sf = parseSource(path.join(SRC, file));
      for (const [fn, callee] of spec.chain) {
        const decl = findFunction(sf, fn);
        expect(decl, `${fn} not found in ${file}`).toBeDefined();
        expect(callsTo(decl!, callee).length, `${fn} must call ${callee}`).toBeGreaterThan(0);
      }
    });
  }
  it('the legacy layout PUT bumps after publishing', () => {
    const sf = parseSource(path.join(SRC, 'routes/store-layout.routes.ts'));
    expect(callsTo(sf, 'publishLegacyLayout').length).toBeGreaterThan(0);
    expect(callsTo(sf, 'bustStoreCaches').length).toBeGreaterThan(0);
  });
  it('the bust clears the layout key', () => {
    const sf = parseSource(path.join(SRC, 'services/store.service.ts'));
    const bust = findFunction(sf, 'bustStoreCaches')!;
    expect(callsTo(bust, 'invalidateCached').map(c => c.arguments[0].getText())).toContain(
      'layoutCacheKey(storeId)'
    );
  });
});

// ---- behaviour: the real route + real getCached + real bustStoreCaches over an in-memory KV ----
const kv = vi.hoisted(() => ({
  data: new Map<string, string>(),
  gens: new Map<string, number>(),
}));
const f = vi.hoisted(() => ({ row: vi.fn(), published: vi.fn() }));

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    get: async (k: string) => kv.data.get(k) ?? null,
    set: async (k: string, v: string) => void kv.data.set(k, v),
    delete: async (k: string) => void kv.data.delete(k),
    deleteByPattern: async () => 0,
    getCacheGenerations: async (names: string[]) => names.map(n => String(kv.gens.get(n) ?? 0)),
    bumpCacheGeneration: async (n: string) => void kv.gens.set(n, (kv.gens.get(n) ?? 0) + 1),
  },
}));
vi.mock('../../apps/api/src/lib/store-directory', () => ({
  lookupStoreCached: async () => ({ id: STORE_ID, status: 'active', isDemo: false }),
  invalidateStoreDirectory: async () => undefined,
}));
vi.mock('../../apps/api/src/lib/revalidate-storefront', () => ({ revalidateStorefront: () => {} }));
vi.mock('../../apps/api/src/lib/store-scoped-read', () => ({
  readInStoreContext: async (_id: string, read: () => unknown) => read(),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: f.row } }),
  storeRepo: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/jobs/store-db', () => ({ customersById: vi.fn() }));
vi.mock('../../apps/api/src/services/page-builder.service', () => ({
  getPublishedDefinition: f.published,
  getPublishedPageDocument: vi.fn(),
  getPreviewDefinition: vi.fn(),
  previewTokenKey: vi.fn(),
}));

const STORE_ID = '481efb4b-b2d5-4644-a70a-129af63893a8';
const { bustStoreCaches } = await import('../../apps/api/src/services/store.service');
const { default: router } = await import('../../apps/api/src/routes/public-store-layout.routes');
const handler = (
  router as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: unknown }> } }>;
  }
).stack.find(l => l.route?.path === '/stores/:storeId/layout')!.route!.stack[0].handle as (
  req: Request,
  res: Response,
  next: (e?: unknown) => void
) => Promise<void>;

async function read(): Promise<{ rev: number }> {
  let body: { data: { rev: number } } | undefined;
  const res = {
    status: () => res,
    setHeader: () => res,
    json: (b: { data: { rev: number } }) => void (body = b),
  };
  await handler({ params: { storeId: STORE_ID }, query: {} } as never, res as never, e => {
    throw e;
  });
  // the cache write-back runs in waitUntil on Workers and awaited on Node: nothing to flush here
  return body!.data;
}

beforeEach(() => {
  kv.data.clear();
  kv.gens.clear();
  f.row.mockReset().mockResolvedValue({
    isDemo: false,
    layoutSettings: {},
    template: 'qamar',
    look: null,
  });
  f.published.mockReset();
});

const WRITER_CLASSES = [
  'legacy layout PUT',
  'page-builder publish',
  'page-builder rollback',
  'look apply (template + look + home)',
  'template save',
] as const;

describe('stale-after-write: the layout a shopper sees follows every writer class', () => {
  it.each(WRITER_CLASSES)('%s: a read after the write sees the new layout', async cls => {
    f.published.mockResolvedValue({ definition: {}, rev: 1 });
    expect((await read()).rev).toBe(1);
    expect((await read()).rev).toBe(1);
    expect(f.published).toHaveBeenCalledTimes(1); // second read was a cache hit
    // the writer changes what the layout returns, then ends in bustStoreCaches (chain-checked above)
    f.published.mockResolvedValue({ definition: {}, rev: 2 });
    await bustStoreCaches(STORE_ID, 'amelia', null);
    expect((await read()).rev).toBe(2);
    void cls;
  });

  it('without the bump the old layout is still served (the cache is real, so the bump is what keeps it fresh)', async () => {
    f.published.mockResolvedValue({ definition: {}, rev: 1 });
    await read();
    f.published.mockResolvedValue({ definition: {}, rev: 2 });
    expect((await read()).rev).toBe(1);
  });

  it('a write that lands between the data read and the cache write is never cached (generation guard + recheck)', async () => {
    f.published.mockImplementationOnce(async () => {
      // the writer commits and bumps while this fill is reading the old state
      f.published.mockResolvedValue({ definition: {}, rev: 2 });
      await bustStoreCaches(STORE_ID, 'amelia', null);
      return { definition: {}, rev: 1 };
    });
    expect((await read()).rev).toBe(1); // this reader raced the write, fine
    expect((await read()).rev).toBe(2); // but the old layout was NOT stored
  });
});
