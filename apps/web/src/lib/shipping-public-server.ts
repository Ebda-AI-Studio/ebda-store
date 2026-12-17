import { API_URL } from './api';
import { fetchWithDeadline, OPTIONAL_READ_DEADLINE_MS } from './fetch-deadline';
import { readShippingZones } from './shipping-public-core';
import type { PublicShippingZone } from './structured-data';

/**
 * The SERVER read of the public shipping rates, for the Product JSON-LD `shippingDetails` (SEO / agent detail only).
 * A slow read ends after the short deadline and that source is left out: the block is omitted, never shown as "free
 * delivery". Never throws, like the browser read (`shipping-public.ts`, which the delivery chip uses and which must
 * not carry a deadline: see its header).
 */
async function fetchJson(url: string): Promise<unknown> {
  try {
    const res = await fetchWithDeadline(url, {
      next: { revalidate: 3600 },
      deadlineMs: OPTIONAL_READ_DEADLINE_MS,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchPublicShippingZonesServer(
  storeId: string
): Promise<PublicShippingZone[]> {
  return readShippingZones(API_URL, storeId, fetchJson);
}
