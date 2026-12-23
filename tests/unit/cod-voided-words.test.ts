// An order whose cash payment ended is not always a cancelled order, and a cancelled order cannot be opened again:
// each sentence names only a step that exists.
import { describe, expect, it } from 'vitest';
import {
  codVoidedArabic,
  codVoidedMessage,
  codVoidedStatementLine,
  showsCodStatementLine,
} from '../../packages/shared/src/cod-voided';

const CANCELLED = 'This order is cancelled or refunded. Make a new order.';
const DELIVERED = 'Cash on delivery is closed on this order. Send a payment link.';
const OPEN =
  'Cash on delivery is closed on this order. Send a payment link, or cancel the order and make a new one.';

describe('words for a voided cash payment', () => {
  it.each(['cancelled', 'refunded'])('a %s order: make a new one', status => {
    expect(codVoidedMessage([status]).messageEn).toBe(CANCELLED);
  });

  it('a delivered order is not told to cancel', () => {
    expect(codVoidedMessage(['delivered', 'shipped']).messageEn).toBe(DELIVERED);
  });

  it.each(['pending', 'confirmed', 'processing', 'shipped'])(
    'a %s order is not called cancelled',
    status => {
      expect(codVoidedMessage([status]).messageEn).toBe(OPEN);
    }
  );

  it('a batch with one open order speaks about the open one', () => {
    expect(codVoidedMessage(['cancelled', 'confirmed']).messageEn).toBe(OPEN);
  });

  it('the Arabic follows the sentence the server sent', () => {
    for (const statuses of [['cancelled'], ['delivered'], ['pending']]) {
      const m = codVoidedMessage(statuses);
      expect(codVoidedArabic(m.messageEn)).toBe(m.messageAr);
    }
  });

  it('a cancelled order (order_closed) shows its line, one already paid back does not', () => {
    expect(showsCodStatementLine('order_voided')).toBe(true);
    expect(showsCodStatementLine('order_closed')).toBe(true);
    expect(showsCodStatementLine('order_refunded')).toBe(false);
  });

  it('the statement line names the order', () => {
    expect(codVoidedStatementLine('ORD-7', false)).toContain('ORD-7');
    expect(codVoidedStatementLine('ORD-7', true)).toContain('ORD-7');
  });

  it.each([
    ['paid', false, true, 'but this order was already paid. Give the customer this cash back.'],
    ['paid', false, false, 'Check whether the customer paid twice'],
    ['paid', true, true, 'already has a refund or a bank dispute.'],
    ['refunded', true, true, 'already has a refund or a bank dispute.'],
    ['disputed', false, true, 'already has a refund or a bank dispute.'],
    ['unpaid', false, false, 'cash was collected, but this order no longer takes cash.'],
    ['failed', false, false, 'cash was collected, but this order no longer takes cash.'],
  ])(
    'a %s order (refund: %s, paid another way: %s) gets its own line',
    (paymentStatus, hasRefund, paidOtherwise, words) => {
      const order = { paymentStatus, hasRefund, paidOtherwise };
      expect(codVoidedStatementLine('ORD-7', false, order)).toContain(words);
      expect(codVoidedStatementLine('ORD-7', true, order)).toContain('ORD-7');
    }
  );

  it.each([false, true])('the statement line never sends the merchant to make an order', arabic => {
    for (const cancelled of [false, true]) {
      const line = codVoidedStatementLine('ORD-7', arabic, {
        orderStatus: cancelled ? 'cancelled' : 'delivered',
        paymentStatus: 'unpaid',
      });
      expect(line).not.toMatch(/record the cash|سجّل الفلوس/);
      expect(/Check the stock|راجع عدد المخزون/.test(line)).toBe(cancelled);
    }
  });
});
