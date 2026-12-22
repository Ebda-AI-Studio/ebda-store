/**
 * Ruling ACCOUNT-CLOSE-2: an account closes only once no store is left, so an owner must be able to ASK for a store's deletion
 * in ANY status. The real `requireStoreAccess` runs here for the three suspensions. Passing it deletes nothing: the request of a
 * platform-suspended store is held by the service (self-service-store-lifecycle.test.ts, "platform suspension"). Mutation: drop
 * `isOwnerLeavingRoute` from the read-only gate or from the over-limit check -> the first test reddens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ gate: vi.fn() }));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withStore: vi.fn(),
}));
vi.mock('@api/middleware/security', () => ({ auditLog: vi.fn() }));
vi.mock('@api/services/platform/access-d1', () => ({
  onAccessD1: async () => true,
  gateRead: (...a: unknown[]) => h.gate(...a),
}));

import { isOwnerLeavingRoute, requireStoreAccess } from '@api/middleware/store-access';

const SID = '11111111-1111-4111-8111-111111111111';
const S = `/api/v1/stores/${SID}`;
const LEAVING: Array<[string, string]> = [
  ['POST', `${S}/deletion/preview`],
  ['POST', `${S}/deletion`],
  ['DELETE', `${S}/deletion`],
  ['POST', `${S}/billing/cancel`],
];

async function call(reason: string | null, method: string, path: string, userId = 'owner') {
  h.gate.mockResolvedValue({
    store: {
      id: SID,
      ownerId: 'owner',
      name: 'S',
      status: 'suspended',
      billingSuspendedReason: reason,
    },
    isStaff: false,
  });
  const next = vi.fn();
  await requireStoreAccess(
    {
      method,
      params: { storeId: SID },
      user: { userId, role: 'store_admin' },
      baseUrl: '',
      path,
      headers: {},
    } as never,
    {} as never,
    next
  );
  return next.mock.calls[0]?.[0];
}

beforeEach(() => h.gate.mockReset());

describe.each([
  ['platform', null],
  ['unpaid', 'unpaid'],
  ['over the store limit', 'over_store_limit'],
])('a store suspended (%s)', (_n, reason) => {
  it.each(LEAVING)('lets its owner %s %s', async (method, path) => {
    expect(await call(reason, method, path)).toBeUndefined();
  });
  it('still refuses every other write, and a stranger', async () => {
    expect([402, 403]).toContain((await call(reason, 'PUT', `${S}/products/p1`))?.statusCode);
    expect(await call(reason, 'POST', `${S}/deletion`, 'stranger')).toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });
});

it('the match is anchored and names only these four calls', () => {
  expect(isOwnerLeavingRoute('POST', `${S}/products/deletion`)).toBe(false);
  expect(isOwnerLeavingRoute('POST', `${S}/deletion/release`)).toBe(false);
  expect(isOwnerLeavingRoute('PUT', `${S}/deletion`)).toBe(false);
  expect(isOwnerLeavingRoute('POST', `${S}/billing/checkout`)).toBe(false);
  expect(isOwnerLeavingRoute('DELETE', S)).toBe(false);
});
