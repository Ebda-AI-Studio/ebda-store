/**
 * 2026-12-01 P1: deleting a store's 3D model fired a deferred R2 orphan check whose `isStillReferenced` opened `withStore()` (a Prisma
 * transaction) for EVERY directory store, including stores served by their Durable Object. On a Worker with no Postgres that raised
 * POSTGRES_REMOVED on every delete (swallowed by the cleanup catch, so the object leaked, and a P1 paged each time). A DO store is
 * now asked through its DO only; no Prisma call is made on such a Worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { withStore } = vi.hoisted(() => ({
  withStore: vi.fn(async () => {
    throw new Error('POSTGRES_REMOVED: a Prisma call reached the Worker');
  }),
}));

vi.mock('../../apps/api/src/lib/postgres-present', () => ({
  postgresRemovedOnThisWorker: () => true,
}));
vi.mock('../../apps/api/src/lib/store-backend', () => ({
  backendFor: async () => 'do',
}));
vi.mock('@ebda/database', () => ({
  currentStoreId: () => {
    throw new Error('no ambient store');
  },
  prisma: {},
  storeDirectory: async () => [{ id: 'do-1' }, { id: 'do-2' }],
  withStore,
}));
const doKeys = vi.hoisted(() => ({ collect: vi.fn(async () => new Set<string>()) }));
vi.mock('../../apps/api/src/lib/r2-do-references', () => ({
  collectDoStoreReferencedKeys: doKeys.collect,
}));
vi.mock('../../apps/api/src/lib/r2-platform-d1-references', () => ({
  platformD1ReferencedKeys: async () => new Set<string>(),
}));
vi.mock('../../apps/api/src/services/storage.service', () => ({
  StorageService: { isAvailable: () => true, delete: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../apps/api/src/config', () => ({
  config: { storagePublicUrl: 'https://cdn.example.com', storageEndpoint: '', storageBucket: '' },
}));

import { deleteR2ObjectIfOrphan } from '../../apps/api/src/services/r2-cleanup.service';
import { StorageService } from '../../apps/api/src/services/storage.service';

beforeEach(() => vi.clearAllMocks());

describe('R2 orphan check on a Worker with no Postgres, DO stores in the directory', () => {
  it('makes no Prisma call (withStore), asks each store DO instead, and deletes the orphaned object', async () => {
    await deleteR2ObjectIfOrphan('https://cdn.example.com/stores/do-1/models/ring.glb', {
      ownerStoreId: 'do-1',
    });
    expect(withStore).not.toHaveBeenCalled();
    expect(doKeys.collect).toHaveBeenCalledTimes(2);
    expect(StorageService.delete).toHaveBeenCalledTimes(1);
  });

  it('an object a DO store still references is kept', async () => {
    doKeys.collect.mockImplementation(async (id: string) =>
      id === 'do-2' ? new Set(['stores/do-1/models/ring.glb']) : new Set<string>()
    );
    await deleteR2ObjectIfOrphan('https://cdn.example.com/stores/do-1/models/ring.glb', {
      ownerStoreId: 'do-1',
    });
    expect(withStore).not.toHaveBeenCalled();
    expect(StorageService.delete).not.toHaveBeenCalled();
  });
});
