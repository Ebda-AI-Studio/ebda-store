/**
 * PLAN-CAPS-1216: the report's DEFAULT readers. An unreadable R2 listing must land in `unreadable` (never as 0 MB, which would hide a store
 * that may be over its cap), and the report must never fire the "storage ceiling failing open" alert (it enforces nothing).
 * Mutation: point the storage reader back at `countUsage` (fails open to 0) -> the store is not in `unreadable` and the alert fires.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  alert: vi.fn(async () => undefined),
  list: vi.fn(async () => {
    throw new Error('R2 listing down');
  }),
}));

vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/services/plan-entitlements', async importOriginal => ({
  ...(await importOriginal<object>()),
  getEntitlements: async () => ({ subscribedPlanCode: 'basic' }),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeRepo: async () => ({ backend: 'do', db: { product: { count: async () => 10 } } }),
}));
vi.mock('@api/services/storage.service', () => ({
  StorageService: { listStoreSizes: h.list },
}));

import { planCapsReport } from '@api/services/plan-caps-report';

beforeEach(() => {
  h.alert.mockClear();
  h.list.mockClear();
});

describe('plan caps report: default readers', () => {
  it('a store whose R2 listing fails is unreadable, not empty, and no fail-open alert fires', async () => {
    const r = await planCapsReport(['11111111-1111-4111-8111-111111111111']);
    expect(h.list).toHaveBeenCalled();
    expect(r.unreadable).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(r.over).toEqual([]);
    expect(h.alert).not.toHaveBeenCalled();
  });
});
