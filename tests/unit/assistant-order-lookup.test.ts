/**
 * An order is found by its number in any spelling, in THIS store only (live 2026-12-07: ORD-TPOBKP-ESDNA exists in the admin, the assistant said
 * "could not find an order with that reference": its order tool took a row id, and the id check could never match a number).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/services/order.service', () => ({ OrderService: {} }));

import { numberCandidates, orderKey, resolveOrderRef } from '@api/smart-layer/order-lookup';

const STORE = 'store-a';
const ORDERS = [
  { id: 'id-1', storeId: STORE, orderNumber: 'ORD-TPOBKP-ESDNA' },
  { id: 'id-2', storeId: STORE, orderNumber: 'ORD-TPOI48-AF32F' },
  { id: 'id-old', storeId: STORE, orderNumber: 'ORD-1717171717171-A1B2C3D4' },
  { id: 'id-other', storeId: 'store-b', orderNumber: 'ORD-OTHERS-12345' },
  { id: 'id-custom', storeId: STORE, orderNumber: 'WEB-20261207-0042' }, // a number of no known shape: only the admin search can find it
];
/** A store-scoped fake of the two order reads the lookup uses (exact number, and the admin search box over the same rows). */
const svc = () => {
  const calls: string[] = [];
  return {
    calls,
    getByOrderNumber: vi.fn(async (storeId: string, n: string) => {
      calls.push(`exact:${n}`);
      const o = ORDERS.find(x => x.storeId === storeId && x.orderNumber === n);
      if (!o)
        throw Object.assign(new Error('Order not found'), { statusCode: 404, code: 'NOT_FOUND' });
      return o;
    }),
    list: vi.fn(async (storeId: string, opts: { search?: string }) => {
      calls.push(`search:${opts.search}`);
      const q = (opts.search ?? '').toUpperCase();
      return { orders: ORDERS.filter(x => x.storeId === storeId && x.orderNumber.includes(q)) };
    }),
  };
};

describe('order number spellings (resolved in this store)', () => {
  const spellings = [
    'ORD-TPOBKP-ESDNA',
    'ord-tpobkp-esdna',
    'Ord Tpobkp Esdna',
    '#ORD-TPOBKP-ESDNA.',
    'ORDTPOBKPESDNA',
    'tpobkp-esdna',
    'TPOBKP ESDNA',
    '  ord_tpobkp_esdna ',
  ];
  for (const s of spellings)
    it(`"${s}" finds the order`, async () => {
      expect(await resolveOrderRef(STORE, s, svc() as never)).toBe('id-1');
    });
  it('an old-format number and Arabic-Indic digits are found too', async () => {
    expect(await resolveOrderRef(STORE, 'ord-1717171717171-a1b2c3d4', svc() as never)).toBe(
      'id-old'
    );
    expect(orderKey('ORD-\u0661\u0662\u0663-ABC')).toBe('ORD123ABC');
  });
  it('the search fallback finds a number typed in a shape no stored form matches (a pasted fragment with extra words)', async () => {
    expect(await resolveOrderRef(STORE, 'ORD-TPOI48-AF32F', svc() as never)).toBe('id-2');
    expect(await resolveOrderRef(STORE, 'TPOI48-AF32F', svc() as never)).toBe('id-2');
  });
  it('a number of no known shape is found by the admin search, compared by its letters and digits', async () => {
    const s = svc();
    expect(await resolveOrderRef(STORE, 'web 20261207 0042', s as never)).toBe('id-custom');
    expect(s.list).toHaveBeenCalled();
  });
  it("another store's number, an invented one and too little to go on are simply not found", async () => {
    expect(await resolveOrderRef(STORE, 'ORD-OTHERS-12345', svc() as never)).toBeNull();
    expect(await resolveOrderRef(STORE, 'ORD-NOPE00-NOPE0', svc() as never)).toBeNull();
    expect(await resolveOrderRef(STORE, 'ab', svc() as never)).toBeNull();
    expect(await resolveOrderRef(STORE, '   ', svc() as never)).toBeNull();
  });
  it('a database error is an error, never "no such order"; "too many matches" and 404 are the only not-found answers', async () => {
    const boom = svc();
    boom.getByOrderNumber.mockRejectedValue(new Error('D1_ERROR: database is locked'));
    await expect(resolveOrderRef(STORE, 'ORD-TPOBKP-ESDNA', boom as never)).rejects.toThrow(
      /locked/
    );
    const searchBoom = svc();
    searchBoom.list.mockRejectedValue(new Error('network down'));
    await expect(resolveOrderRef(STORE, 'ORD-NOPE00-NOPE0', searchBoom as never)).rejects.toThrow(
      /network/
    );
    const broad = svc();
    broad.list.mockRejectedValue(
      Object.assign(new Error('too many'), { statusCode: 422, code: 'ORDER_SEARCH_TOO_BROAD' })
    );
    expect(await resolveOrderRef(STORE, 'ORD-NOPE00-NOPE0', broad as never)).toBeNull();
  });
  it('part of a number never opens another order: it is reported as a partial match', async () => {
    const part = svc();
    part.list.mockResolvedValue({
      orders: [{ id: 'id-old', orderNumber: 'ORD-1717123456171-A1B2C3D4' }],
    });
    expect(await resolveOrderRef(STORE, '123456', part as never)).toEqual({ partial: true });
    expect(await resolveOrderRef(STORE, 'TPOBKP', svc() as never)).toEqual({ partial: true });
  });
  it('every lookup carries the store of the turn', async () => {
    const s = svc();
    await resolveOrderRef(STORE, 'ord-tpobkp-esdna', s as never);
    for (const c of s.getByOrderNumber.mock.calls) expect(c[0]).toBe(STORE);
  });
  it('a row id is passed through (the admin read still scopes it to the store)', async () => {
    const id = '0b8a6f0e-4c1d-4e0e-9c3a-5d6f7a8b9c0d';
    expect(await resolveOrderRef(STORE, id, svc() as never)).toBe(id);
  });
  it('candidates: a number typed without the prefix or the dashes is rebuilt in the stored shapes', () => {
    expect(numberCandidates('tpobkp esdna')).toContain('ORD-TPOBKP-ESDNA');
    expect(numberCandidates('ORDTPOBKPESDNA')).toContain('ORD-TPOBKP-ESDNA');
  });
});
