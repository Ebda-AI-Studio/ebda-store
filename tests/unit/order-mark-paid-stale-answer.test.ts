/**
 * The merchant answers "how did the money come in?" on a page that may be old: a cash row can appear meanwhile. A transfer or
 * InstaPay answer must then be refused, never booked as cash. Tested through the service, where the answer can get lost.
 */
import { describe, expect, it, vi } from 'vitest';

const findFirst = vi.fn();
const codMarkPaid = vi.fn();
vi.mock('@api/lib/repo-factory', async orig => ({
  ...(await orig<object>()),
  storeDb: async () => ({ order: { findFirst: (...a: unknown[]) => findFirst(...a) } }),
  storeMoney: async () => ({ codMarkPaid: (...a: unknown[]) => codMarkPaid(...a) }),
}));

const { OrderService } = await import('@api/services/order.service');

const withCashRow = {
  id: 'o1',
  storeId: 's1',
  orderNumber: 'N-1',
  status: 'pending',
  paymentStatus: 'unpaid',
  total: 10000,
  walletAmount: 0,
  payments: [{ id: 'p1', provider: 'cod', status: 'cod_pending', amount: 10000 }],
};

describe('mark paid with an answer from an old page', () => {
  it.each(['bank_transfer', 'instapay'] as const)(
    'refuses %s when a cash row appeared meanwhile',
    async method => {
      findFirst.mockResolvedValue(withCashRow);
      await expect(OrderService.markCodPaid('s1', 'o1', 'u1', method)).rejects.toMatchObject({
        statusCode: 409,
        code: 'PAYMENT_CHANGED',
      });
      expect(codMarkPaid).not.toHaveBeenCalled();
    }
  );
});
