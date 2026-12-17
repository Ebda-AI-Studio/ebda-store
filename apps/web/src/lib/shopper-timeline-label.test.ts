import { describe, expect, it } from 'vitest';
import { shopperTimelineLabel } from './shopper-order-status';

describe('shopperTimelineLabel', () => {
  it.each([
    ['order.created', 'order', true, 'اتعمل الطلب'],
    ['order.created', 'order', false, 'Order placed'],
    ['order.cancelled', 'order', true, 'اتلغى'],
    ['order.shipped', 'order', false, 'Shipped'],
    ['order.partial_refund', 'audit', false, 'Part of the amount was refunded'],
    ['order.refund_via_provider', 'audit', true, 'اتردّ المبلغ'],
    ['shipment.in_transit', 'shipment', false, 'Shipment update'],
  ] as const)('%s (%s, ar=%s)', (kind, source, ar, words) => {
    expect(shopperTimelineLabel(kind, source, ar)).toBe(words);
  });

  it('has nothing for an unknown event, never the raw name', () => {
    expect(shopperTimelineLabel('order.moq_override', 'audit', false)).toBeNull();
    expect(shopperTimelineLabel('order.admin_created', 'audit', true)).toBeNull();
    expect(shopperTimelineLabel('weird', 'audit', false)).toBeNull();
  });
});
