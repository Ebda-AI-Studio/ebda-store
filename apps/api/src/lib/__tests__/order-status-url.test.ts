import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { orderStatusUrl } from '../order-status-url';
import { verifyOrderStatusLinkToken } from '../order-status-link-token';

const STORE = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';

describe('the shopper status link in the owner WhatsApp message (register row 3252)', () => {
  const saved = process.env.ORDER_STATUS_LINK_SECRET;
  beforeEach(() => {
    process.env.ORDER_STATUS_LINK_SECRET = 'x'.repeat(40);
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.ORDER_STATUS_LINK_SECRET;
    else process.env.ORDER_STATUS_LINK_SECRET = saved;
  });

  it('is a signed /o/ link on the shop own address that opens exactly this order', () => {
    const url = orderStatusUrl({ slug: 'souq', domain: null }, STORE, {
      id: ORDER,
      status: 'confirmed',
    });
    expect(url).toMatch(/^https:\/\/souq\.[^/]+\/o\/[^/]+$/);
    const token = url!.split('/o/')[1]!;
    expect(verifyOrderStatusLinkToken(token)).toEqual({ storeId: STORE, orderId: ORDER });
  });

  it('uses the custom domain when the shop has one', () => {
    const url = orderStatusUrl({ slug: 'souq', domain: 'shop.example.com' }, STORE, {
      id: ORDER,
      status: 'shipped',
    });
    expect(url?.startsWith('https://shop.example.com/o/')).toBe(true);
  });

  it('makes no link for a cancelled or refunded order', () => {
    for (const status of ['cancelled', 'refunded'])
      expect(orderStatusUrl({ slug: 'souq' }, STORE, { id: ORDER, status })).toBeUndefined();
  });

  it('makes no link, and does not throw, when the signing secret is not set', () => {
    delete process.env.ORDER_STATUS_LINK_SECRET;
    expect(
      orderStatusUrl({ slug: 'souq' }, STORE, { id: ORDER, status: 'confirmed' })
    ).toBeUndefined();
  });
});
