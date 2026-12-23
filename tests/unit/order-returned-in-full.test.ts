/**
 * Row 4240: an order that came back in full keeps its status and is only labelled. The label needs every unit on a completed
 * return AND all of the money given back.
 */
import { describe, expect, it, vi } from 'vitest';
import { returnedInFullIds } from '../../apps/api/src/lib/order-refunds';

const { storeDb } = vi.hoisted(() => ({ storeDb: vi.fn() }));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({ storeDb }));

interface Ret {
  id: string;
  orderId: string;
  type: string;
  amount: number;
  items: Array<{ orderItemId: string; quantity: number }>;
}

function fakeDb(returns: Ret[]) {
  return {
    return: {
      findMany: vi.fn(async ({ where }: { where: { type: { in?: string[]; not?: string } } }) =>
        returns
          .filter(r => (where.type.in ? where.type.in.includes(r.type) : r.type !== where.type.not))
          .map(r => ({ ...r, refundMethod: 'cash', refundAmount: r.amount }))
      ),
    },
    payment: { findMany: vi.fn(async () => []) },
    orderEvent: { findMany: vi.fn(async () => []) },
    walletTransaction: { findMany: vi.fn(async () => []) },
  };
}

const order = {
  id: 'o1',
  total: 1000,
  status: 'delivered',
  paymentStatus: 'paid',
  items: [
    { id: 'a', quantity: 2 },
    { id: 'b', quantity: 1 },
  ],
};
const ret = (id: string, amount: number, items: Ret['items'], type = 'return'): Ret => ({
  id,
  orderId: 'o1',
  type,
  amount,
  items,
});
const run = async (returns: Ret[], o = order) => {
  storeDb.mockResolvedValue(fakeDb(returns));
  return [...(await returnedInFullIds('s1', [o]))];
};

const first = ret('r1', 600, [{ orderItemId: 'a', quantity: 2 }]);
const last = ret('r2', 400, [{ orderItemId: 'b', quantity: 1 }]);

describe('returnedInFullIds', () => {
  it('labels an order whose parts add up to every unit and all of the money', async () => {
    expect(await run([first, last])).toEqual(['o1']);
  });

  it('does not label a partial return', async () => {
    expect(await run([first])).toEqual([]);
  });

  it('does not label when the delivery fee was kept', async () => {
    expect(await run([first, { ...last, amount: 350 }])).toEqual([]);
  });

  it('never counts an exchanged unit', async () => {
    expect(await run([first, { ...last, type: 'exchange' }])).toEqual([]);
  });

  it('does not label an order whose money was never taken', async () => {
    storeDb.mockClear();
    const unpaid = { ...order, paymentStatus: 'unpaid' };
    expect([...(await returnedInFullIds('s1', [unpaid]))]).toEqual([]);
    expect(storeDb).not.toHaveBeenCalled(); // nothing is read for it
  });

  it('leaves a refunded or cancelled order to its own status', async () => {
    expect(await run([first, last], { ...order, status: 'refunded' })).toEqual([]);
    expect(await run([first, last], { ...order, status: 'cancelled' })).toEqual([]);
  });
});
