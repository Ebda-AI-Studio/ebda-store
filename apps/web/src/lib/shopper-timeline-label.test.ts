import { describe, expect, it } from 'vitest';
import { shopperStatusChange, shopperTimelineLabel } from './shopper-order-status';

describe('shopperTimelineLabel', () => {
  it.each([
    ['order.created', 'order', true, 'اتعمل الطلب'],
    ['order.created', 'order', false, 'Order placed'],
    ['order.cancelled', 'order', true, 'اتلغى'],
    ['order.shipped', 'order', false, 'Shipped'],
    // neutral: the row does not say partial, queued or done
    ['order.partial_refund', 'audit', false, 'A partial refund was recorded'],
    ['order.refund_via_provider', 'audit', false, 'A refund was recorded'],
    ['order.refund_via_provider', 'audit', true, 'اتسجّل استرداد'],
    ['shipment.in_transit', 'shipment', false, 'In transit'],
    ['shipment.in_transit', 'shipment', true, 'الشحنة في الطريق'],
    ['shipment.out_for_delivery', 'shipment', false, 'Out for delivery'],
    ['shipment.some_new_carrier_state', 'shipment', false, 'Shipment update'],
  ] as const)('%s (%s, ar=%s)', (kind, source, ar, words) => {
    expect(shopperTimelineLabel(kind, source, ar)).toBe(words);
  });

  it('has nothing for an unknown event, never the raw name', () => {
    expect(shopperTimelineLabel('order.moq_override', 'audit', false)).toBeNull();
    expect(shopperTimelineLabel('order.admin_created', 'audit', true)).toBeNull();
    expect(shopperTimelineLabel('weird', 'audit', false)).toBeNull();
  });
});

describe('shopperStatusChange', () => {
  it('says the change in the shopper words, never the stored codes', () => {
    expect(shopperStatusChange('pending', 'cancelled', false)).toBe(
      'Awaiting confirmation → Cancelled'
    );
    const ar = shopperStatusChange('pending', 'cancelled', true);
    expect(ar).toContain('اتلغى');
    expect(ar).not.toMatch(/pending|cancelled/);
  });
});
