import { describe, it, expect } from 'vitest';
import { shopperOrderStatusLabel } from './shopper-order-status';

describe('shopperOrderStatusLabel (the order-status page a shopper opens from a link)', () => {
  it('an InstaPay order waiting for the transfer reads as a sentence, never the raw enum', () => {
    expect(shopperOrderStatusLabel('awaiting_payment_confirmation', true)).toBe('بانتظار التحويل');
    expect(shopperOrderStatusLabel('awaiting_payment_confirmation', false)).toBe(
      'Waiting for your transfer'
    );
  });

  it('keeps the existing labels', () => {
    expect(shopperOrderStatusLabel('shipped', true)).toBe('اتشحن');
    expect(shopperOrderStatusLabel('delivered', false)).toBe('Delivered');
  });

  it('an unknown status is a neutral label, never a snake_case token', () => {
    for (const ar of [true, false]) {
      const label = shopperOrderStatusLabel('some_new_state', ar);
      expect(label).not.toMatch(/_/);
      expect(label).not.toContain('some_new_state');
    }
  });
});
