import { API_URL } from './api';
import { shippingBase, shippingZonesFrom } from './shipping-public-core';
import type { PublicShippingZone } from './structured-data';

/**
 * Shipping rates for the storefront, READ FROM THE BROWSER (the delivery chip on the product page and the order receipt
 * import this). It has no server deadline on purpose: a timeout here would be cached as "no zones" for the page session,
 * and with no zones the chip falls back to the store-wide delivery days, a promise the shopper's zone may not keep.
 * The server read for the Product JSON-LD is `shipping-public-server.ts`.
 * (tests/unit/server-fetch-has-deadline.test.ts fails if a module the browser imports uses the server deadline.)
 *
 * Never throws: each source degrades independently. See `shipping-public-core.ts` for the two sources and the path.
 */
async function fetchJson(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, { next: { revalidate: 3600 } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchPublicShippingZones(storeId: string): Promise<PublicShippingZone[]> {
  if (!storeId || storeId === 'demo') return [];
  const base = shippingBase(API_URL, storeId);

  const [zonesJson, ratesJson] = await Promise.all([
    fetchJson(base),
    fetchJson(`${base}/area-rates`),
  ]);

  return shippingZonesFrom(zonesJson, ratesJson);
}
