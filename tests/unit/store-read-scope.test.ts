/**
 * Store reads through the platform router, inside and outside a store scope.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => 'sent'),
}));

import { assertStoreReadNotForeign, runInStoreScope, TenantScopeViolation } from '@ebda/database';
import { platformRouter } from '../../apps/api/src/services/platform/router';

const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';

const read = (method: string, where: unknown) => {
  const postgres = vi.fn(async () => 'answered');
  return { postgres, run: () => platformRouter.route('store', method, [{ where }], postgres) };
};

describe('store reads inside a store scope', () => {
  it.each([
    ['findUnique', { id: THEIRS }],
    ['findFirst', { AND: [{ id: { equals: THEIRS } }] }],
    ['findMany', { id: { in: [MINE, THEIRS] } }],
    ['count', { id: THEIRS }],
  ])('%s with another id throws', async (method, where) => {
    const r = read(method, where);
    await expect(runInStoreScope(MINE, async () => r.run())).rejects.toBeInstanceOf(
      TenantScopeViolation
    );
    expect(r.postgres).not.toHaveBeenCalled();
  });

  it.each([
    ['its own id', { id: MINE }],
    ['a slug', { slug: 'somewhere' }],
    ['every other store', { id: { not: MINE } }],
  ])('a read of %s is answered', async (_name, where) => {
    const r = read('findFirst', where);
    await expect(runInStoreScope(MINE, async () => r.run())).resolves.toBe('answered');
  });

  it('a read with no store scope is answered', async () => {
    await expect(read('findUnique', { id: THEIRS }).run()).resolves.toBe('answered');
  });

  it('the named hatches pass, as in the shared check', () => {
    for (const hatch of ['platform-operator', 'owner-role-tx'] as const)
      expect(() =>
        assertStoreReadNotForeign('findUnique', { where: { id: THEIRS } }, { storeId: MINE, hatch })
      ).not.toThrow();
  });
});
