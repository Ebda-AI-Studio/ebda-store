import type { PublicShippingZone } from './structured-data';

/**
 * The parts of the public shipping read that do not depend on WHERE it runs (no fetch here, so nothing in this file is
 * server or browser code): the endpoint address and the reshaping of the two answers. The server read
 * (`shipping-public-server.ts`, with a deadline) and the browser read (`shipping-public.ts`, used by the delivery chip
 * and the order receipt) both build on it.
 *
 * TWO SOURCES, and both are required. Ebda has two shipping models:
 *   - `ShippingZone`     — named zones, carry a delivery-day estimate
 *   - `ShippingAreaRate` — per-governorate/area rates, no day estimate
 *
 * Real merchants overwhelmingly use AREA RATES: that is what the admin's `AreaRateEditor` writes, and Demo Store (the
 * reference store) has a full Egypt area list with ZERO zones. Reading zones alone shipped a block that was silently
 * dead for every such store.
 *
 * MOUNT PATH: shipping routes are mounted under `/stores`, so the public endpoints are
 * `/stores/public/:storeId/shipping[...]` — NOT `/public/:storeId/shipping`.
 */
function shippingBase(apiUrl: string, storeId: string): string {
  return `${apiUrl}/stores/public/${encodeURIComponent(storeId)}/shipping`;
}

/** Both sources, read with the caller's own `getJson` (the server one has a deadline, the browser one has none). */
export async function readShippingZones(
  apiUrl: string,
  storeId: string,
  getJson: (url: string) => Promise<unknown>
): Promise<PublicShippingZone[]> {
  if (!storeId || storeId === 'demo') return [];
  const base = shippingBase(apiUrl, storeId);
  const [zonesJson, ratesJson] = await Promise.all([getJson(base), getJson(`${base}/area-rates`)]);
  return shippingZonesFrom(zonesJson, ratesJson);
}

function shippingZonesFrom(zonesJson: unknown, ratesJson: unknown): PublicShippingZone[] {
  const out: PublicShippingZone[] = [];

  const zones = (zonesJson as { data?: { zones?: unknown } } | null)?.data?.zones;
  if (Array.isArray(zones)) {
    for (const z of zones as Array<Record<string, unknown>>) {
      out.push({
        name: String(z.name ?? ''),
        deliveryFee: Number(z.deliveryFee ?? 0),
        freeShippingThreshold: (z.freeShippingThreshold as number | null) ?? null,
        estimatedDaysMin: (z.estimatedDaysMin as number | null) ?? null,
        estimatedDaysMax: (z.estimatedDaysMax as number | null) ?? null,
        estimatedDays: (z.estimatedDays as number | null) ?? null,
        areas: Array.isArray(z.areas) ? (z.areas as unknown[]).map(String) : [],
        areasAr: Array.isArray(z.areasAr) ? (z.areasAr as unknown[]).map(String) : [],
      });
    }
  }

  const rates = (ratesJson as { data?: { rates?: unknown } } | null)?.data?.rates;
  if (Array.isArray(rates)) {
    for (const r of rates as Array<Record<string, unknown>>) {
      out.push({
        name: String(r.area ?? r.governorate ?? ''),
        deliveryFee: Number(r.deliveryFee ?? 0),
        freeShippingThreshold: (r.freeShippingThreshold as number | null) ?? null,
        // Area rates carry no delivery estimate. Keeping these null makes
        // `shippingDetailsJsonLd` omit `deliveryTime` instead of inventing one.
        estimatedDaysMin: null,
        estimatedDaysMax: null,
        estimatedDays: null,
      });
    }
  }

  return out;
}
