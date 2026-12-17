/**
 * The Postgres arms of the order search by phone (the same behaviour on a DO store is proven on a real StoreDO in
 * workers-do/long-search-terms.test.ts): a complete number in any form adds an exact arm for every stored spelling.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeMoney: async () => null,
}));
vi.mock('./admin-search.service', () => ({
  matchingCustomers: async () => ({
    userIds: [],
    guestOrderIds: [],
    truncated: false,
    usersTruncated: false,
    guestsTruncated: false,
  }),
}));
vi.mock('../lib/order-search-ids', () => ({
  ORDER_SEARCH_CUSTOMER_ID_CAP: 1000,
  orderSearchIds: async () => [],
  orderSearchIdsSql: () => '',
}));

import { orderSearchWhere } from './order.service';

const phoneArm = (arms: unknown[]) =>
  JSON.stringify(arms).includes('"path":["phone"],"equals"') ? arms : null;

describe('orderSearchWhere: a complete phone number', () => {
  it.each(['01099998888', '+20 10 9999 8888', '٠١٠٩٩٩٩٨٨٨٨'])(
    '%s adds an exact arm for each stored spelling, on the indexed and on the plain path',
    async typed => {
      for (const indexed of [true, false]) {
        const arms = await orderSearchWhere('s1', typed, { indexed });
        const text = JSON.stringify(arms);
        expect(phoneArm(arms), `${typed} indexed=${indexed}`).not.toBeNull();
        for (const v of ['+201099998888', '201099998888', '01099998888']) {
          expect(text).toContain(`"equals":"${v}"`);
        }
      }
    }
  );
  it('a name or part of a number adds none', async () => {
    for (const typed of ['Mona', '0109999']) {
      expect(phoneArm(await orderSearchWhere('s1', typed))).toBeNull();
    }
  });
});
