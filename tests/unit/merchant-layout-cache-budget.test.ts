import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const f = vi.hoisted(() => ({
  directory: vi.fn(),
  row: vi.fn(),
  published: vi.fn(),
  kvRead: vi.fn(),
  kvSet: vi.fn(),
  generationRead: vi.fn(),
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
    set: f.kvSet,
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
  f.row.mockResolvedValue({ isDemo: false, layoutSettings: {}, template: 'qamar', look: null });
  f.published.mockResolvedValue({ definition: {}, rev: 3 });
  f.kvRead.mockResolvedValue(null);
  f.generationRead.mockImplementation(async (names: string[]) => names.map(() => '0'));
});

describe('committed merchant layout cache budget', () => {
  it('a merchant layout is cached: a miss costs one KV read + the guarded fill, a hit costs only the KV read', async () => {
    f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo: false });
    const miss = await read();
    expect(f.kvRead).toHaveBeenCalledWith(`public:layout:v3:${storeId}`);
    expect(f.generationRead).toHaveBeenCalled(); // the guarded fill: generation read before the data read
    expect(f.row).toHaveBeenCalledTimes(1);
    expect(miss.json).toHaveBeenCalledTimes(1);
    const body = miss.json.mock.calls[0][0];
    // the same entry now answers: no store row, no page-revision read, no generation read
    f.generationRead.mockClear();
    f.row.mockClear();
    f.published.mockClear();
    f.kvRead.mockResolvedValue({ isDemo: false, body });
    const hit = await read();
    expect(hit.json).toHaveBeenCalledWith(body);
    expect(f.row).not.toHaveBeenCalled();
    expect(f.published).not.toHaveBeenCalled();
    expect(f.generationRead).not.toHaveBeenCalled();
  });

  it('a showroom row uses the same key and the same cache', async () => {
    f.directory.mockResolvedValue({ id: storeId, status: 'active', isDemo: true });
    const cached = { success: true, data: { rev: 4 } };
    f.kvRead.mockResolvedValue({ isDemo: true, body: cached });
    expect((await read()).json).toHaveBeenCalledWith(cached);
    expect(f.kvRead).toHaveBeenCalledWith(`public:layout:v3:${storeId}`);
    expect(f.row).not.toHaveBeenCalled();
    expect(f.generationRead).not.toHaveBeenCalled();
  });

  it('a missing store row is a 404 and is never written to the cache', async () => {
    f.directory.mockResolvedValue({ id: storeId, status: 'active' });
    f.row.mockResolvedValue(null);
    const res = await read();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(f.kvSet).not.toHaveBeenCalled();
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
