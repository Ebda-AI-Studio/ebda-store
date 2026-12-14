/**
 * COD-RECEIPT-PENDING-MARKER-1: the order read model's `receiptPending` flag. Pending = what the DO op `codReceiptPending`
 * answers (the repair predicate); only a paid order with a COD payment row asks; a state that cannot be read is OMITTED
 * (unknown is not empty), logged masked; the DO read is chunked at 90 ids.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { warn: h.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/repo-factory', () => ({ storeMoney: vi.fn() }));

import { withReceiptPending } from '@api/lib/order-receipt-state';

const cod = (id: string) => ({ id });
const card = (id: string) => ({ id });
const moneyOf = (pending: string[] | Error) => {
  const codReceiptPending = vi.fn(async (a: { orderIds: string[] }) => {
    if (pending instanceof Error) throw pending;
    return { pending: a.orderIds.filter(id => pending.includes(id)) };
  });
  return { codReceiptPending } as never;
};

beforeEach(() => h.warn.mockClear());

describe('withReceiptPending', () => {
  it('true for exactly what the DO predicate returns, false for every other order (no local pre-filter)', async () => {
    const money = moneyOf(['a']);
    const out = await withReceiptPending('s', [cod('a'), cod('b'), card('c')], async () => money);
    expect(out.map(o => [o.id, o.receiptPending])).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
    ]);
    const fn = (money as unknown as { codReceiptPending: ReturnType<typeof vi.fn> })
      .codReceiptPending;
    expect(fn.mock.calls[0]![0].orderIds).toEqual(['a', 'b', 'c']);
  });

  it('a pending order the retry no longer reaches carries receiptCanRetry false; no other order has the field', async () => {
    const codReceiptPending = vi.fn(async () => ({ pending: ['old', 'new'], retryable: ['new'] }));
    const out = await withReceiptPending(
      's',
      [cod('old'), cod('new'), cod('fine')],
      async () => ({ codReceiptPending }) as never
    );
    expect(out).toEqual([
      { id: 'old', receiptPending: true, receiptCanRetry: false },
      { id: 'new', receiptPending: true },
      { id: 'fine', receiptPending: false },
    ]);
  });

  it('no orders: no read', async () => {
    const money = moneyOf([]);
    await withReceiptPending('s', [], async () => money);
    expect(
      (money as unknown as { codReceiptPending: ReturnType<typeof vi.fn> }).codReceiptPending
    ).not.toHaveBeenCalled();
  });

  it('unknown is not empty: a read error omits the field for the orders that needed it, logs masked', async () => {
    const out = await withReceiptPending('store-1', [cod('a'), card('c')], async () =>
      moneyOf(new Error('SECRET order 1001 +201000000000'))
    );
    expect('receiptPending' in out[0]!).toBe(false); // neither pending nor issued
    expect('receiptPending' in out[1]!).toBe(false); // every order is unknown when the read fails
    const logged = JSON.stringify(h.warn.mock.calls);
    expect(logged).toContain('store-1');
    expect(logged).not.toContain('SECRET');
    expect(logged).not.toContain('1001');
  });

  it('a store that is not on a Durable Object has no such state: omitted, not false', async () => {
    const out = await withReceiptPending('s', [cod('a')], async () => null);
    expect('receiptPending' in out[0]!).toBe(false);
  });

  it('chunks the ids at 90 per read (the DO binds 100 parameters)', async () => {
    const orders = Array.from({ length: 200 }, (_, i) => cod(`o${i}`));
    const money = moneyOf(['o0', 'o150']);
    const out = await withReceiptPending('s', orders, async () => money);
    const fn = (money as unknown as { codReceiptPending: ReturnType<typeof vi.fn> })
      .codReceiptPending;
    expect(fn.mock.calls.map(c => c[0].orderIds.length)).toEqual([90, 90, 20]);
    expect(out.filter(o => o.receiptPending).map(o => o.id)).toEqual(['o0', 'o150']);
  });
});
