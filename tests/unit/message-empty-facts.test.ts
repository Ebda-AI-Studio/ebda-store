/**
 * A message never prints a label with nothing behind it. The order jobs send "shipped" without a tracking number and "cancelled"
 * without a reason, so shoppers got "Track your package with: " and "Reason: .".
 */
import { describe, expect, it } from 'vitest';
import {
  PUSH_TEMPLATES,
  SMS_TEMPLATES,
  renderSmsTemplate,
  type NotificationData,
} from '../../packages/shared/src/notifications';

const data: NotificationData = {
  customerName: 'Mona',
  orderNumber: 'ORD-1',
  storeId: 's1',
  storeName: 'Demo',
};
const both = (event: 'order_shipped' | 'order_cancelled', extra: Partial<NotificationData> = {}) =>
  (['en', 'ar'] as const).flatMap(l => [
    renderSmsTemplate(SMS_TEMPLATES[event][l], { ...data, ...extra }, l),
    renderSmsTemplate(PUSH_TEMPLATES[event].body[l], { ...data, ...extra }, l),
  ]);

describe('messages without the fact they name', () => {
  it('shipped without a tracking number says only that it was shipped', () => {
    expect(both('order_shipped')).toEqual([
      'Hi Mona, your order #ORD-1 has been shipped.',
      'Your order #ORD-1 is on its way.',
      'أهلاً Mona، طلبك رقم #ORD-1 اتشحن.',
      'طلبك رقم #ORD-1 في الطريق ليك.',
    ]);
  });

  it('cancelled without a reason names no reason', () => {
    expect(both('order_cancelled')).toEqual([
      'Hi Mona, your order #ORD-1 has been cancelled. Contact us for support.',
      'Your order #ORD-1 has been cancelled.',
      'أهلاً Mona، طلبك رقم #ORD-1 اتلغى. كلّمنا لو محتاج مساعدة.',
      'طلبك رقم #ORD-1 اتلغى.',
    ]);
  });

  it('a blank value counts as none', () => {
    expect(both('order_shipped', { trackingNumber: ' ' })).toEqual(both('order_shipped'));
  });

  it('with the fact, the sentence stays', () => {
    for (const text of both('order_shipped', { trackingNumber: 'TRK-9' }))
      expect(text).toContain(': TRK-9');
    for (const text of both('order_cancelled', { reason: 'Out of stock' }))
      expect(text).toContain(': Out of stock.');
  });
});
