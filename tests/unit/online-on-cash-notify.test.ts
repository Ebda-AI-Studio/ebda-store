/**
 * PAY-CHECK-BEFORE-RETRY-1222: online money on a cash order reaches the merchant by bell and by one email.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notifyStore = vi.fn();
const sendOnlineOnCash = vi.fn();
const taken = new Set<string>();
vi.mock('@api/services/socket.service', () => ({
  socketService: { notifyStore: (...a: unknown[]) => notifyStore(...a) },
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: { sendOnlineOnCash: (...a: unknown[]) => sendOnlineOnCash(...a) },
}));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    getClient: () => ({
      set: async (key: string) => (taken.has(key) ? null : (taken.add(key), 'OK')),
      del: async (key: string) => Number(taken.delete(key)),
    }),
  },
}));
vi.mock('@ebda/database', () => ({
  withStore: async () => ({
    name: 'Shop',
    settings: { defaultLanguage: 'en' },
    owner: { email: 'owner@example.com' },
  }),
}));

const { tellMerchantOfOnlineOnCash } = await import('@api/lib/online-on-cash-notify');

const paid = {
  kind: 'paid_online_on_cash_order',
  orderId: 'o1',
  context: { orderNumber: 'A-7' },
};

beforeEach(() => {
  notifyStore.mockReset();
  sendOnlineOnCash.mockReset();
  taken.clear();
});

describe('tellMerchantOfOnlineOnCash', () => {
  it('rings and mails for the merchant events only, naming the order', async () => {
    await tellMerchantOfOnlineOnCash('s1', [
      paid,
      { kind: 'late_capture_after_cash', orderId: 'o2' },
      { kind: 'amount_mismatch', orderId: 'o3' },
    ]);
    expect(notifyStore.mock.calls.map(c => [c[1].type, c[1].data.url])).toEqual([
      ['paid_online_on_cash_order', '/stores/s1/orders/o1'],
      ['late_capture_after_cash', '/stores/s1/orders/o2'],
    ]);
    expect(notifyStore.mock.calls[0][1].message).toContain('Order A-7:');
    expect(sendOnlineOnCash).toHaveBeenCalledTimes(2);
  });

  it.each([
    'paid_online_on_cash_order',
    'paid_online_cash_chosen',
    'duplicate_capture',
    'late_capture_after_cash',
  ])('%s: the bell text carries the order number, not the placeholder', async kind => {
    await tellMerchantOfOnlineOnCash('s1', [{ ...paid, kind }]);
    const { message } = notifyStore.mock.calls[0][1];
    expect(message).toContain('A-7');
    expect(message).not.toContain('{number}');
  });

  it('an unchecked earlier payment: the approved sentence, the order and the reference', async () => {
    await tellMerchantOfOnlineOnCash('s1', [
      {
        kind: 'unchecked_earlier_payment',
        orderId: 'o9',
        context: { orderNumber: 'A-7', reference: 'ref-42' },
      },
    ]);
    const { message } = notifyStore.mock.calls[0][1];
    expect(message).toContain(
      "We could not check an earlier payment for this order. Look in the payment company's dashboard before you ship or refund, then fix the connection."
    );
    expect(message).toContain('A-7');
    expect(message).toContain('ref-42');
    expect(sendOnlineOnCash).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ kind: 'unchecked_earlier_payment', reference: 'ref-42' })
    );
    // a second retry of the same order sends nothing more
    await tellMerchantOfOnlineOnCash('s1', [
      { kind: 'unchecked_earlier_payment', orderId: 'o9', context: { orderNumber: 'A-7' } },
    ]);
    expect(notifyStore).toHaveBeenCalledTimes(1);
    expect(sendOnlineOnCash).toHaveBeenCalledTimes(1);
  });

  it('rings once and sends one mail per order and event', async () => {
    await tellMerchantOfOnlineOnCash('s1', [paid]);
    await tellMerchantOfOnlineOnCash('s1', [paid]);
    expect(notifyStore).toHaveBeenCalledTimes(1);
    expect(sendOnlineOnCash).toHaveBeenCalledTimes(1);
  });

  it('the money call hands a webhook alert to this notice, outside the answer', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../../apps/api/src/lib/repo-factory.ts', import.meta.url)),
      'utf8'
    );
    expect(src).toMatch(
      /cfWaitUntil\(\s*import\('\.\/online-on-cash-notify\.js'\)\.then\(m =>\s*m\.tellMerchantOfOnlineOnCash\(storeId, applied\)/
    );
  });

  it('a mail that could not be queued is tried again on the next event', async () => {
    sendOnlineOnCash.mockRejectedValueOnce(new Error('queue down'));
    await tellMerchantOfOnlineOnCash('s1', [paid]);
    await tellMerchantOfOnlineOnCash('s1', [paid]);
    expect(sendOnlineOnCash).toHaveBeenCalledTimes(2);
    expect(sendOnlineOnCash.mock.calls[1][1]).toMatchObject({ orderId: 'o1' });
  });

  it('a failing bell still mails, and a failing mail never throws', async () => {
    notifyStore.mockImplementation(() => {
      throw new Error('down');
    });
    sendOnlineOnCash.mockRejectedValue(new Error('down'));
    await expect(tellMerchantOfOnlineOnCash('s1', [paid])).resolves.toBeUndefined();
    expect(sendOnlineOnCash).toHaveBeenCalledTimes(1);
  });
});
