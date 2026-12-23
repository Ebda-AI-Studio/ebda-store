/**
 * Ruling ACCOUNT-CLOSE-2: an account closes only once no store is left, so the owner of a store paused over billing or the store
 * limit may ask for its deletion and take that back. A store WE suspended (or for a reason nobody knows) reaches the request
 * only so that the service can refuse it by name and say to contact us (self-service-store-lifecycle.test.ts). The real
 * `requireStoreAccess` runs here. Mutation: drop `isOwnerLeavingRoute` from the read-only gate or from the over-limit check ->
 * the first test reddens; drop `isBillingPause` -> "cannot take back" reddens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ gate: vi.fn() }));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withStore: vi.fn(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(),
}));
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
  ['unpaid', 'unpaid'],
  ['over the store limit', 'over_store_limit'],
])('a store billing paused (%s)', (_n, reason) => {
  it.each(LEAVING)('lets its owner %s %s', async (method, path) => {
    expect(await call(reason, method, path)).toBeUndefined();
  });
});

describe.each([
  ['by us', null],
  ['for an unknown reason', 'something_new'],
])('a store suspended %s', (_n, reason) => {
  it('its owner reaches the request (the service refuses it by name) and cannot take one back', async () => {
    expect(await call(reason, 'POST', `${S}/deletion/preview`)).toBeUndefined();
    expect(await call(reason, 'POST', `${S}/deletion`)).toBeUndefined();
    expect(await call(reason, 'DELETE', `${S}/deletion`)).toMatchObject({
      statusCode: 403,
      code: 'STORE_SUSPENDED',
    });
  });
});

describe.each([
  ['by us', null],
  ['unpaid', 'unpaid'],
  ['over the store limit', 'over_store_limit'],
])('any suspended store (%s)', (_n, reason) => {
  it('still refuses every other write, and a stranger', async () => {
    expect([402, 403]).toContain((await call(reason, 'PUT', `${S}/products/p1`))?.statusCode);
    expect(await call(reason, 'POST', `${S}/deletion`, 'stranger')).toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });
});

it('the match is anchored and names only these three calls', () => {
  expect(isOwnerLeavingRoute('POST', `${S}/products/deletion`)).toBe(false);
  expect(isOwnerLeavingRoute('POST', `${S}/export`)).toBe(false);
  expect(isOwnerLeavingRoute('PUT', `${S}/deletion`)).toBe(false);
  expect(isOwnerLeavingRoute('POST', `${S}/billing/cancel`)).toBe(false);
  expect(isOwnerLeavingRoute('DELETE', S)).toBe(false);
});
