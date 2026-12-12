/** Audit row 10: the product page names instalments only where the checkout has a method that offers them. */
import { afterEach, expect, it, vi } from 'vitest';
import { fetchInstalmentOffer } from './instalment-offer';

const shop = { id: 's1', settings: { instalments: { enabled: true, months: 12, markupPct: 0 } } };
const config = (data: unknown, status = 200) => {
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify({ success: true, data }), { status })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
afterEach(() => vi.unstubAllGlobals());

it('cash on delivery, cards and a kiosk payment are not instalments', async () => {
  config({ cod: {}, methods: {} });
  expect(await fetchInstalmentOffer(shop)).toBeNull();
  config({
    methods: { paymob: [{ code: 'card' }, { code: 'kiosk' }], kashier: [{ code: 'wallet' }] },
  });
  expect(await fetchInstalmentOffer(shop)).toBeNull();
});

it('valU or Kashier instalments count; gold only where the shop allowed it', async () => {
  config({ methods: { paymob: [{ code: 'card' }, { code: 'valu' }] }, goldPrepaidOnly: true });
  expect(await fetchInstalmentOffer(shop)).toEqual({ gold: false });
  config({ methods: { kashier: [{ code: 'bnpl' }] }, goldPrepaidOnly: false });
  expect(await fetchInstalmentOffer(shop)).toEqual({ gold: true });
});

it('an unknown answer is no offer, and a shop without the estimate is never asked', async () => {
  config({}, 500);
  expect(await fetchInstalmentOffer(shop)).toBeNull();
  const asked = config({ methods: { paymob: [{ code: 'valu' }] } });
  expect(await fetchInstalmentOffer({ id: 's1', settings: {} })).toBeNull();
  expect(await fetchInstalmentOffer({ id: 's1', settings: { instalments: null } })).toBeNull();
  expect(asked).not.toHaveBeenCalled();
});
