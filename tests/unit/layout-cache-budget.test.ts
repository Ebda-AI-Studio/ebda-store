import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

/**
 * PERF-LAYOUT-CACHE: the committed layout response is cached for EVERY store (it was the demo showroom only). A store row read
 * and a published-revision read are StoreDO calls; a warm read makes neither (KV only), a cold one makes them once.
 */
const f = vi.hoisted(() => ({
  directory: vi.fn(),
  row: vi.fn(),
  published: vi.fn(),
  kvRead: vi.fn(),
  kvWrite: vi.fn(),
  generationRead: vi.fn(),
  kv: new Map<string, unknown>(),
}));

vi.mock('@api/lib/store-directory', () => ({ lookupStoreCached: f.directory }));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_id: string, read: () => unknown) => read(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: f.row } }),
  storeRepo: vi.fn(),
}));
vi.mock('@api/lib/jobs/store-db', () => ({ customersById: vi.fn() }));
vi.mock('@api/services/page-builder.service', () => ({
  getPublishedDefinition: f.published,
  getPublishedPageDocument: vi.fn(),
  getPreviewDefinition: vi.fn(),
  previewTokenKey: vi.fn(),
}));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    get: f.kvRead,
    set: f.kvWrite,
    delete: vi.fn(),
    getCacheGenerations: f.generationRead,
  },
}));

import router from '@api/routes/public-store-layout.routes';

const storeId = '481efb4b-b2d5-4644-a70a-129af63893a8';
const handler = router.stack.find(layer => layer.route?.path === '/stores/:storeId/layout').route
  .stack[0].handle;

async function read(query: Record<string, string> = {}) {
  const req = { params: { storeId }, query };
  const res = { status: vi.fn().mockReturnThis(), setHeader: vi.fn(), json: vi.fn() };
  const next = vi.fn();
  await handler(req as unknown as Request, res as unknown as Response, next);
  expect(next.mock.calls).toEqual([]);
  return res;
}

beforeEach(() => {
  vi.resetAllMocks();
  f.kv.clear();
  f.row.mockResolvedValue({ layoutSettings: {}, template: 'qamar', look: null });
  f.published.mockResolvedValue({ definition: {}, rev: 3 });
  f.kvRead.mockImplementation(async (k: string) => f.kv.get(k) ?? null);
  f.kvWrite.mockImplementation(async (k: string, v: string) => void f.kv.set(k, JSON.parse(v)));
  f.generationRead.mockImplementation(async (names: string[]) => names.map(() => '0'));
});

const storeDoReads = () => f.row.mock.calls.length + f.published.mock.calls.length;

describe('committed layout cache, every store', () => {
  for (const isDemo of [false, true, undefined]) {
    it(`a ${isDemo === false ? 'merchant' : isDemo ? 'showroom' : 'hint-less'} store: cold read fills once, warm read makes no StoreDO call`, async () => {
      f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo });
      const cold = await read();
      expect(storeDoReads()).toBe(2); // the store row + the published home revision
      expect(f.kv.has(`public:layout:v3:${storeId}`)).toBe(true);
      f.row.mockClear();
      f.published.mockClear();
      f.generationRead.mockClear();
      const warm = await read();
      expect(storeDoReads()).toBe(0);
      expect(f.generationRead).not.toHaveBeenCalled();
      expect(warm.json.mock.calls).toEqual(cold.json.mock.calls);
      expect(warm.setHeader.mock.calls).toEqual(cold.setHeader.mock.calls);
    });
  }

  it('a missing store row is a 404 and is never stored', async () => {
    f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo: false });
    f.row.mockResolvedValue(null);
    expect((await read()).status).toHaveBeenCalledWith(404);
    expect(f.kv.size).toBe(0);
    expect(f.kvWrite).not.toHaveBeenCalled();
  });

  it('a store the directory no longer lists active is a 404 even with a warm entry (status is checked before the cache)', async () => {
    f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo: false });
    await read();
    f.directory.mockResolvedValue(null);
    const res = await read();
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('draft reads keep the existing store-bound key and private response for either demo hint', async () => {
    for (const isDemo of [true, false]) {
      f.kvRead.mockClear();
      f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo });
      f.kvRead.mockResolvedValue({ layout: {} });
      const res = await read({ _layoutDraft: 'test-draft' });
      expect(f.kvRead).toHaveBeenCalledExactlyOnceWith(
        `layout-preview:${storeId}:test-draft`,
        true
      );
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
      expect(res.json.mock.calls[0]?.[0]?.data.isDraft).toBe(true);
      expect(f.generationRead).not.toHaveBeenCalled();
    }
  });

  it('does not fetch a layout for a directory miss', async () => {
    f.directory.mockResolvedValue(null);
    const res = await read();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(f.row).not.toHaveBeenCalled();
    expect(f.kvRead).not.toHaveBeenCalled();
  });
});
