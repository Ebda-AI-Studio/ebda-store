/** SUSPEND-TWO-HOLDS-1222: the one answer to "does the platform hold this store", and the write gate that reads it. */
import { describe, expect, it } from 'vitest';
import { heldByPlatform } from '../../apps/api/src/lib/platform-hold';
import { suspendedWriteBlock } from '../../apps/api/src/middleware/store-access';

const STATUSES = ['active', 'inactive', 'suspended'];
const BILLS = [null, 'unpaid', 'over_store_limit'];
const HOLDS = [null, 'admin', 'unknown'];

describe('heldByPlatform', () => {
  for (const status of STATUSES)
    for (const bill of BILLS)
      for (const hold of HOLDS) {
        // only a suspended store is held; with no reason at all it is held too (we do not know why, so nothing may open it)
        const held = status === 'suspended' && !(bill !== null && hold === null);
        it(`${status}, bill ${bill}, hold ${hold}: ${held ? 'held' : 'not held'}`, () => {
          expect(
            heldByPlatform({ status, billingSuspendedReason: bill, platformSuspendedReason: hold })
          ).toBe(held);
        });
      }
});

describe('money back to customers of a suspended store (SUSPEND-REFUND-1)', () => {
  const S = '/api/v1/stores/s1';
  it.each([
    ['only its bill', 'unpaid', null, true],
    ['reason unknown, bill open', 'unpaid', 'unknown', true],
    ['reason unknown, over the store limit', 'over_store_limit', 'unknown', true],
    ['reason unknown, bill paid since', null, 'unknown', true],
    ['an admin', null, 'admin', false],
    ['an admin, bill open too', 'unpaid', 'admin', false],
    ['no reason on the row (an admin, previous release)', null, null, false],
  ])('%s (bill %s, hold %s): refund and cancel allowed = %s', (_who, bill, hold, may) => {
    const store = {
      status: 'suspended',
      billingSuspendedReason: bill,
      platformSuspendedReason: hold,
    };
    const refused = (method: string, path: string, body?: unknown, moneyBack?: boolean) =>
      suspendedWriteBlock(store, 'store_admin', method, path, body, moneyBack) !== null;
    expect(refused('POST', `${S}/orders/o1/instapay-refund`)).toBe(!may);
    expect(refused('PUT', `${S}/orders/o1/status`, { status: 'cancelled' })).toBe(!may);
    expect(refused('POST', '/', undefined, true)).toBe(!may); // POST /payments/refund
    // never selling or publishing
    expect(refused('PUT', `${S}/orders/o1/status`, { status: 'shipped' })).toBe(true);
    expect(refused('POST', `${S}/orders`)).toBe(true);
    expect(refused('PUT', `${S}/products/p1`)).toBe(true);
    expect(refused('PUT', S, { status: 'active' })).toBe(true);
  });
});

describe('writes on a store held by us with a bill open too', () => {
  const store = {
    status: 'suspended',
    billingSuspendedReason: 'unpaid',
    platformSuspendedReason: 'admin',
  };
  const S = '/api/v1/stores/s1';

  it('paying stays possible', () => {
    expect(suspendedWriteBlock(store, 'store_admin', 'POST', `${S}/billing/checkout`)).toBeNull();
  });

  it.each([
    ['DELETE', S],
    ['PUT', `${S}/products/p1`],
    // SUSPEND-REFUND-1: we refund for a store we suspended; a bill on top must not hand that back to its owner
    ['POST', `${S}/orders/o1/instapay-refund`],
  ])('%s %s is refused as suspended by us, never as "pay to bring it back"', (method, path) => {
    const block = suspendedWriteBlock(store, 'store_admin', method, path);
    expect(block).toMatchObject({ statusCode: 403, code: 'STORE_SUSPENDED' });
    expect(block!.details).toMatchObject({ reason: 'platform' });
    expect(block!.message).not.toMatch(/billing/i);
  });
});
