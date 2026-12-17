import { toAsciiDigits } from '../ascii-digits';
import { EGYPT_GOVERNORATES, isAddedArea } from '../data/egypt-areas';
import { foldPlaceName } from './delivery-window';

/** A delivery price of one area, as the store holds it. Fees are integer piasters. */
interface AreaRateLike {
  area: string;
  areaAr?: string | null;
  governorate: string;
  governorateAr?: string | null;
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: boolean;
}

/**
 * The order total from which delivery is free, or null. 0 or less is NOT an amount: the settings form used to store a typed -500
 * as 0, which made every delivery of that area free beside the price the owner had set. Free delivery is a delivery price of 0.
 */
export function freeOverAmount(threshold: number | null | undefined): number | null {
  return threshold != null && threshold > 0 ? threshold : null;
}

/** This order total gets free delivery under that "free over" amount. Both in piasters. */
export function reachesFreeOver(threshold: number | null | undefined, orderTotal: number): boolean {
  const over = freeOverAmount(threshold);
  return over !== null && orderTotal >= over;
}

/** How people write an area of our list besides its two names. Only names that mean no other place. */
const ALSO_WRITTEN: Readonly<Record<string, readonly string[]>> = {
  '6th of October City': [
    '6th of October',
    '6 October',
    '6 October City',
    'السادس من أكتوبر',
    '6 أكتوبر',
    'مدينة 6 أكتوبر',
  ],
  '10th of Ramadan City': [
    '10th of Ramadan',
    '10 Ramadan',
    '10 Ramadan City',
    'العاشر من رمضان',
    '10 رمضان',
    'مدينة 10 رمضان',
  ],
  'Shorouk City': ['Shorouk', 'الشروق'],
  'Obour City': ['Obour', 'العبور'],
};

/**
 * One key for the ways people type the same place name: `foldPlaceName`, plus digits (٦ = 6), hamza on waw and yeh, punctuation,
 * the article («ال» on any word, El / Al) and spaces, except between two numbers. The WHOLE name still has to match:
 * «القاهرة الجديدة» is not «القاهرة». Not used for zones: `zoneForAddress` keeps its own, stricter fold.
 */
// pq-allow(unused-export): test seam, imported by packages/shared/src/__tests__/area-rate.test.ts
export function placeKey(name: string | null | undefined): string {
  const words = foldPlaceName(toAsciiDigits(name ?? ''))
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return words
    .filter(w => words.length === 1 || (w !== 'el' && w !== 'al'))
    .map(w => (w.length >= 4 && w.startsWith('ال') ? w.slice(2) : w))
    .reduce((key, w) => key + (/\p{N}$/u.test(key) && /^\p{N}/u.test(w) ? ' ' : '') + w, ''); // "Block 1-2" is not "Block 12"
}

interface Place<R> {
  governorate: string[];
  names: string[];
  /** The store's price, or null: the owner closed this area or never priced it. */
  rate: R | null;
}

const keys = (names: ReadonlyArray<string | null | undefined>) =>
  names.map(placeKey).filter(Boolean);

interface ListedPlace extends Omit<Place<never>, 'rate'> {
  added: boolean;
  /** ISO code of its governorate, and the area / governorate as the list spells them. */
  code: string;
  en: string;
  ar: string;
  governorateEn: string;
  governorateAr: string;
}

let listed: ListedPlace[] | undefined;
const listedPlaces = () =>
  (listed ??= EGYPT_GOVERNORATES.flatMap(g =>
    g.areas.map(a => ({
      governorate: keys([g.en, g.ar]),
      names: keys([a.en, a.ar, ...(ALSO_WRITTEN[a.en] ?? [])]),
      added: isAddedArea(g.en, a.en),
      code: g.code,
      en: a.en,
      ar: a.ar,
      governorateEn: g.en,
      governorateAr: g.ar,
    }))
  ));

const overlap = (a: readonly string[], b: readonly string[]) => a.some(x => b.includes(x));

/** Every area of our list and every area of the owner's own, each with its price or null. */
function placesOf<R extends AreaRateLike>(rates: readonly R[]): Array<Place<R>> {
  const priced = rates.map(r => {
    const own = keys([r.governorate, r.governorateAr]);
    const sameGovernorate = listedPlaces().filter(p => overlap(p.governorate, own));
    const known = sameGovernorate.find(p => p.names.includes(placeKey(r.area)));
    return {
      known,
      // both names of the governorate, also for an area of the owner's own saved with only one of them
      governorate: [...own, ...(sameGovernorate[0]?.governorate ?? [])],
      names: [...keys([r.area, r.areaAr]), ...(known?.names ?? [])],
      rate: r.isActive ? r : null,
    };
  });
  const covered = new Set(priced.map(p => p.known));
  return [
    ...priced,
    ...listedPlaces()
      // An area added to our list after the store was priced has no row, and that is not a closed area: it stays out of
      // the "all of Egypt has one price" checks exactly as it did before the area existed.
      .filter(p => !covered.has(p) && !p.added)
      .map(p => ({ governorate: p.governorate, names: p.names, rate: null })),
  ];
}

/** The one price all these places share (same fee, same free-over amount), or null when one differs or has none. */
function sharedRate<R extends AreaRateLike>(places: ReadonlyArray<Place<R>>): R | null {
  const first = places[0]?.rate;
  if (!first) return null;
  const same = places.every(
    p =>
      p.rate !== null &&
      p.rate.deliveryFee === first.deliveryFee &&
      freeOverAmount(p.rate.freeShippingThreshold) === freeOverAmount(first.freeShippingThreshold)
  );
  return same ? first : null;
}

/**
 * EGYPT-CITIES-PRICE-1 (rule revised after the AI review of #1440): a governorate's NEW areas (added to our list after the store
 * was priced) take its price ONLY when the owner covered the WHOLE governorate before the list grew: every ORIGINAL area of
 * it has an ACTIVE rate row, and all of them carry the same fee and free-over amount. A governorate priced in part (one row,
 * a few areas, a closed or missing original) opens nothing: its new areas stay unpriced, never free, and the owner is told.
 * A new area with a row of its own (open or closed) is always answered by that row, so a closed one stays closed.
 */
const govCodeByKey = (() => {
  let m: Map<string, string> | undefined;
  return () =>
    (m ??= new Map(
      EGYPT_GOVERNORATES.flatMap(g => keys([g.en, g.ar]).map(k => [k, g.code] as const))
    ));
})();

/** Every rate row of the store by `<governorate code>|<area key>` (each language and each spelling of the row): built ONCE per call. */
function indexRows<R extends AreaRateLike>(rates: readonly R[]): Map<string, R> {
  const byCode = govCodeByKey();
  const index = new Map<string, R>();
  for (const r of rates) {
    const code = keys([r.governorate, r.governorateAr])
      .map(k => byCode.get(k))
      .find(Boolean);
    if (!code) continue;
    for (const k of keys([r.area, r.areaAr]))
      if (!index.has(`${code}|${k}`)) index.set(`${code}|${k}`, r);
  }
  return index;
}

const rowOf = <R>(index: Map<string, R>, code: string, names: readonly string[]): R | undefined => {
  for (const k of names) {
    const r = index.get(`${code}|${k}`);
    if (r) return r;
  }
  return undefined;
};

/**
 * The governorates the store priced as ONE whole before the list grew, each with a row that carries the shared price
 * (governorate code -> that row). Shared with the admin editor so the notice follows the same rule as checkout.
 */
export function inheritingGovernorates<R extends AreaRateLike>(
  rates: readonly R[],
  index: Map<string, R> = indexRows(rates)
): Map<string, R> {
  const out = new Map<string, R>();
  for (const [code, originals] of originalPlaces()) {
    let first: R | undefined;
    let whole = originals.length > 0;
    for (const names of originals) {
      const r = rowOf(index, code, names);
      if (!r || !r.isActive) {
        whole = false;
        break;
      }
      if (!first) first = r;
      else if (
        r.deliveryFee !== first.deliveryFee ||
        freeOverAmount(r.freeShippingThreshold) !== freeOverAmount(first.freeShippingThreshold)
      ) {
        whole = false;
        break;
      }
    }
    if (whole && first) out.set(code, first);
  }
  return out;
}

/** Per governorate code: the name keys of each ORIGINAL area (the list as it was before EGYPT-CITIES-1). */
const originalPlaces = (() => {
  let m: Map<string, string[][]> | undefined;
  return () =>
    (m ??= new Map(
      EGYPT_GOVERNORATES.map(g => [
        g.code,
        g.areas
          .filter(a => !isAddedArea(g.en, a.en))
          .map(a => keys([a.en, a.ar, ...(ALSO_WRITTEN[a.en] ?? [])])),
      ])
    ));
})();

/** The row a typed NEW area inherits, or null (not a new area, it has a row of its own, or its governorate was not priced whole). */
function inheritedAreaRate<R extends AreaRateLike>(
  index: Map<string, R>,
  covered: Map<string, R>,
  typed: string,
  typedGov: string
): R | null {
  const fresh = listedPlaces().filter(
    p => p.added && p.names.includes(typed) && (!typedGov || p.governorate.includes(typedGov))
  );
  // the same name in two governorates (no governorate typed): not clear which one is meant
  if (fresh.length !== 1) return null;
  const place = fresh[0]!;
  if (rowOf(index, place.code, place.names)) return null; // its own row, open or closed, is the answer
  return covered.get(place.code) ?? null;
}

/**
 * The area price an address gets, for both order engines (apps/api `resolveShippingFee` and the StoreDO port). `rates` holds
 * the switched-off rows too, so an area the owner closed never takes another area's price.
 *
 *  1. Governorate and area as the website sends them (our English names): that row.
 *  2. The area by `placeKey`, English or Arabic; Ebda Chat sends what the shopper typed and no governorate. Two places of that
 *     name count only when they cost the same; with different prices the answer is null, also when a zone has the name. 14
 *     governorates share their name with their capital («المنيا»): without a governorate such a name means all of it.
 *  3. A zone (`zoneOfAddress`), as before.
 *  4. A governorate typed as the area, when all of it has one price.
 *  5. Any other name, when ALL of Egypt has one price and there is no zone: there is only one price the owner could mean.
 *
 * Otherwise null: never a price the owner did not set for that place.
 */
export function matchAreaPrice<R extends AreaRateLike, Z>(
  rates: readonly R[],
  zones: readonly Z[],
  address: { area: string; governorate: string },
  zoneOfAddress: () => Z | null
): { rate: R } | { zone: Z } | null {
  const area = address.area.toLowerCase();
  const gov = address.governorate.toLowerCase();
  if (gov.trim()) {
    const exact = rates.find(
      r => r.isActive && r.area.toLowerCase() === area && r.governorate.toLowerCase() === gov
    );
    if (exact) return { rate: exact };
  }

  const typed = placeKey(address.area);
  const typedGov = placeKey(address.governorate);
  const open = rates.some(r => r.isActive);
  const places = open ? placesOf(rates) : [];
  const inGov = places.filter(p => !typedGov || p.governorate.includes(typedGov));
  if (typed) {
    const named = inGov.filter(p => p.names.includes(typed));
    // the capital or the whole governorate of that name: without a governorate the address does not say which
    const meant =
      typedGov || named.length === 0
        ? named
        : places.filter(p => named.includes(p) || p.governorate.includes(typed));
    const rate = sharedRate(meant);
    if (rate) return { rate };
    if (named.some(p => p.rate)) return null;
  }

  const zone = zoneOfAddress();
  if (zone) return { zone };
  if (!typed || inGov.length === 0) return null;

  // EGYPT-CITIES-PRICE-1: an area added to our list after the store was priced takes its governorate's price only when the
  // owner priced the WHOLE governorate (every original area active at one price); otherwise it stays unpriced (null), never free.
  const index = indexRows(rates);
  const inherited = inheritedAreaRate(index, inheritingGovernorates(rates, index), typed, typedGov);
  if (inherited) return { rate: inherited };

  const wholeGovernorate = sharedRate(inGov.filter(p => p.governorate.includes(typed)));
  if (wholeGovernorate) return { rate: wholeGovernorate };
  const onePrice = zones.length === 0 ? sharedRate(places) : null;
  return onePrice && { rate: onePrice };
}

/** A new area answered by its governorate's price: a stand-in for a rate row the store does not hold. */
interface InheritedAreaRate {
  /** Stable and never a database id: `inherited:<governorate code>:<area key>`. */
  id: string;
  governorate: string;
  governorateAr: string;
  area: string;
  areaAr: string;
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: true;
  inherited: true;
}

/**
 * The storefront's list of ACTIVE priced areas plus the new areas that inherit their governorate's price (EGYPT-CITIES-PRICE-1).
 * `rates` must hold the store's switched-off rows too: an area with ANY row of its own (a closed one included) never inherits,
 * so a closed new area stays closed. The inheritance map is built once, not per area.
 */
export function withInheritedAreaRates<R extends AreaRateLike>(
  rates: readonly R[]
): Array<R | InheritedAreaRate> {
  const index = indexRows(rates);
  const covered = inheritingGovernorates(rates, index);
  const out: Array<R | InheritedAreaRate> = rates.filter(r => r.isActive);
  for (const place of listedPlaces()) {
    if (!place.added) continue;
    const from = covered.get(place.code);
    if (!from || rowOf(index, place.code, place.names)) continue;
    out.push({
      id: `inherited:${place.code}:${place.names[0]}`,
      governorate: place.governorateEn,
      governorateAr: place.governorateAr,
      area: place.en,
      areaAr: place.ar,
      deliveryFee: from.deliveryFee,
      freeShippingThreshold: from.freeShippingThreshold,
      isActive: true,
      inherited: true,
    });
  }
  return out;
}

/**
 * The "rest of Egypt" zone: one that lists no areas, or names the whole country («Egypt» / «مصر», the zone every store used
 * before area pricing). Only such a zone may price an address that no other zone or area rate matched; a zone that names
 * places never prices a place it does not name (found-money 3361, ZONE-REST-OF-EGYPT-1).
 */
export function isCatchAllZone(z: {
  areas?: readonly string[] | null;
  areasAr?: readonly string[] | null;
}): boolean {
  const names = [...(z.areas ?? []), ...(z.areasAr ?? [])];
  return names.length === 0 || names.some(n => ['egypt', 'مصر'].includes(placeKey(n)));
}
