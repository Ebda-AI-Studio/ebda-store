/**
 * A paused customer group (`isActive: false`) already prices its members normally (resolve-unit-price). Offers aimed at
 * that group must not match them either. The pure targeting math runs for real; only the database and the shared
 * buyer-group loader (which returns paused groups too, with their flag) are faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ loadBuyerGroup: vi.fn(), findMany: vi.fn() }));

vi.mock('@ebda/database', () => ({
  prisma: { promotion: { findMany: h.findMany }, order: { count: vi.fn(async () => 0) } },
}));
vi.mock('../../apps/api/src/services/price-resolver.service', () => ({
  loadBuyerGroup: h.loadBuyerGroup,
}));

import {
  resolveBestPromotion,
  resolveCustomerContext,
} from '../../apps/api/src/services/promotion-resolver';
import type { BuyerIdentity } from '../../apps/api/src/lib/buyer-identity';

const STORE = 'store-1';
const buyer = { kind: 'session', userId: 'u1' } as unknown as BuyerIdentity;
const forTheGroup = {
  id: 'group-offer',
  // The columns the resolver reads straight off the row; Prisma guarantees `name`, so the fixture carries one.
  name: 'Group offer',
  nameAr: null,
  buyOneGetOneFree: false,
  priority: 0,
  type: 'percentage',
  value: 10,
  maxDiscount: null,
  customerGroupId: 'g1',
  firstOrderOnly: false,
  minOrderAmount: null,
  minQuantity: null,
  scopeProductIds: [],
  scopeCategoryIds: [],
  createdAt: new Date(),
};
const cartItems = [{ productId: 'p1', categoryIds: ['c1'], quantity: 1, lineTotal: 10000 }];

async function offerFor(isActive: boolean) {
  h.loadBuyerGroup.mockResolvedValue({ id: 'g1', isActive });
  const who = await resolveCustomerContext(STORE, {}, buyer);
  return { who, best: await resolveBestPromotion(STORE, { ...who, cartItems }) };
}

describe('offers aimed at a customer group', () => {
  beforeEach(() => {
    h.findMany.mockResolvedValue([forTheGroup]);
  });

  it('reach a member of an active group', async () => {
    const { who, best } = await offerFor(true);

    expect(who.customerGroupId).toBe('g1');
    // What this test is about: the offer reaches the member. toMatchObject on purpose - pinning the whole object
    // shape made this line fail on every field the resolver gained, and the fields are not the behaviour under test.
    expect(best).toMatchObject({ promotionId: 'group-offer', discount: 1000, freeQuantities: [] });
  });

  it('do not reach a member of a paused group', async () => {
    const { who, best } = await offerFor(false);

    expect(who.customerGroupId).toBeNull();
    expect(best).toBeNull();
  });
});
