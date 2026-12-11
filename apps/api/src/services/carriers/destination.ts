/**
 * Where does this parcel go? The ONE reader of an order's shipping address for every courier.
 *
 * Each way to place an order writes the place differently:
 *   shop checkout     governorate + governorateAr, area + areaAr, city ''
 *   admin, by phone   governorate, area, city = the governorate again
 *   Ebda Chat         area only (no governorate, no city)
 *   assistant / MCP   city only, free text (a governorate or a district)
 *   older / imported  state or city as the governorate
 * Adapters read ONE shape: `state` = governorate, `area` / `areaAr` = the district in both languages.
 * Nothing is guessed here: what is not written down stays empty, and the merchant chooses the place.
 */
import { EGYPT_GOVERNORATES as CHECKOUT_GOVERNORATES } from '@ebda/shared';
import type { ShipmentAddress } from './types';
import { canonicalGovernorate, normalizeName } from './egypt-areas';

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

/** The governorate of one of our own checkout areas, by its exact name; null when two have that name. */
function governorateOfArea(area: string | undefined): string | undefined {
  if (!area) return undefined;
  const q = normalizeName(area);
  const hits = CHECKOUT_GOVERNORATES.filter(g =>
    g.areas.some(a => normalizeName(a.en) === q || normalizeName(a.ar) === q)
  );
  return hits.length === 1 ? hits[0].en : undefined;
}

export function readDestination(
  address: unknown
): Pick<ShipmentAddress, 'city' | 'state' | 'area' | 'areaAr'> {
  const a = (address && typeof address === 'object' ? address : {}) as Record<string, unknown>;
  const city = text(a.city);
  // `city` is the district when it is not just the governorate written again
  const cityIsGovernorate =
    !!city &&
    (!!canonicalGovernorate(city) || city === text(a.governorate) || city === text(a.state));
  const area = text(a.area) ?? (city && !cityIsGovernorate ? city : undefined);
  const state =
    text(a.governorate) ??
    text(a.governorateAr) ??
    text(a.state) ??
    (cityIsGovernorate ? city : undefined) ??
    governorateOfArea(area);
  return { city: city ?? state ?? '', state, area, areaAr: text(a.areaAr) };
}
