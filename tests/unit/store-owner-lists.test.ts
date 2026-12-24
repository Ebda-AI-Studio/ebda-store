/** The hub and directory lists take one owner id or `ALL_STORES`. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const d1All = vi.fn(async () => [] as unknown[]);
vi.mock('../../apps/api/src/services/platform/billing-d1', async importOriginal => ({
  ...(await importOriginal<object>()),
  d1All: (...a: unknown[]) => d1All(...(a as [])),
}));

import { ownedStoreIds } from '../../apps/api/src/lib/cross-store';
import {
  hubFanoutStoreIds,
  hubStoreIdsAfter,
  hubStorePage,
} from '../../apps/api/src/lib/platform-hub';
import { ALL_STORES, type StoreOwner } from '../../apps/api/src/lib/store-owner';
import { pageDirectoryStoreIds } from '../../apps/api/src/services/platform/directory-d1';

const lists: Array<[string, (owner: StoreOwner) => Promise<unknown>]> = [
  ['hubStorePage', ownerId => hubStorePage({ ownerId, skip: 0, take: 10 })],
  ['hubFanoutStoreIds', owner => hubFanoutStoreIds(owner)],
  ['hubStoreIdsAfter', owner => hubStoreIdsAfter(owner)],
  ['pageDirectoryStoreIds', ownerId => pageDirectoryStoreIds({ ownerId, skip: 0, take: 10 })],
];

beforeEach(() => d1All.mockClear());

describe.each(lists)('%s', (_name, list) => {
  it.each(['', undefined])('requires an owner: %j throws before any query', async owner => {
    await expect(list(owner as StoreOwner)).rejects.toMatchObject({
      code: 'STORE_OWNER_REQUIRED',
    });
    expect(d1All).not.toHaveBeenCalled();
  });

  it('lists every store for ALL_STORES', async () => {
    await list(ALL_STORES);
    expect(d1All.mock.calls[0]).toHaveLength(1 + (_name === 'hubStorePage' ? 2 : 0));
  });
});

describe('ownedStoreIds', () => {
  it('requires an owner id', async () => {
    await expect(ownedStoreIds('')).rejects.toMatchObject({ code: 'STORE_OWNER_REQUIRED' });
  });

  it('returns no limit for ALL_STORES', async () => {
    await expect(ownedStoreIds(ALL_STORES)).resolves.toBeUndefined();
  });
});
