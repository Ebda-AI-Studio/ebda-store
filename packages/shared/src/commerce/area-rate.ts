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

let listed: Array<Omit<Place<never>, 'rate'> & { added: boolean }> | undefined;
const listedPlaces = () =>
  (listed ??= EGYPT_GOVERNORATES.flatMap(g =>
    g.areas.map(a => ({
      governorate: keys([g.en, g.ar]),
      names: keys([a.en, a.ar, ...(ALSO_WRITTEN[a.en] ?? [])]),
      added: isAddedArea(g.en, a.en),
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
      .map(({ added: _added, ...p }) => ({ ...p, rate: null })),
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
 * The governorate price a NEW area (added after the store was priced, no row of its own) inherits: the one price all the
 * governorate's active rows share (same fee, same free-over amount). Null when the governorate has no priced row, when its
 * rows differ, or when the typed name is not a new area of ours: a price is never made up, and "unpriced" is never "free".
 */
function inheritedAreaRate<R extends AreaRateLike>(
  rates: readonly R[],
  typed: string,
  typedGov: string
): R | null {
  const fresh = listedPlaces().filter(
    p => p.added && p.names.includes(typed) && (!typedGov || p.governorate.includes(typedGov))
  );
  if (fresh.length === 0) return null;
  const govKeys = fresh[0]!.governorate;
  // the same name in two governorates (no governorate typed): not clear which one is meant
  if (fresh.some(p => !overlap(p.governorate, govKeys))) return null;
  const rows = rates.filter(r => overlap(keys([r.governorate, r.governorateAr]), govKeys));
  // an own row (open or closed) is that area's answer, not an inheritance
  if (rows.some(r => keys([r.area, r.areaAr]).some(k => fresh[0]!.names.includes(k)))) return null;
  const active = rows.filter(r => r.isActive);
  const first = active[0];
  if (!first) return null;
  const same = active.every(
    r =>
      r.deliveryFee === first.deliveryFee &&
      freeOverAmount(r.freeShippingThreshold) === freeOverAmount(first.freeShippingThreshold)
  );
  return same ? first : null;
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

  // EGYPT-CITIES-PRICE-1: an area added to our list after the store was priced takes its governorate's price when every
  // priced area of that governorate has the same one; with mixed prices it stays unpriced (null), never free.
  const inherited = inheritedAreaRate(rates, typed, typedGov);
  if (inherited) return { rate: inherited };

  const wholeGovernorate = sharedRate(inGov.filter(p => p.governorate.includes(typed)));
  if (wholeGovernorate) return { rate: wholeGovernorate };
  const onePrice = zones.length === 0 ? sharedRate(places) : null;
  return onePrice && { rate: onePrice };
}

/**
 * The storefront's list of priced areas plus the new areas that inherit their governorate's price (EGYPT-CITIES-PRICE-1),
 * so checkout offers them. Same rule as `matchAreaPrice`: a governorate whose priced areas differ adds nothing.
 */
export function withInheritedAreaRates<
  R extends Pick<
    AreaRateLike,
    'governorate' | 'governorateAr' | 'area' | 'areaAr' | 'deliveryFee' | 'freeShippingThreshold'
  >,
>(rates: readonly R[]): R[] {
  const asLike = rates.map(r => ({ ...r, isActive: true }));
  const extra: R[] = [];
  for (const g of EGYPT_GOVERNORATES) {
    for (const a of g.areas) {
      if (!isAddedArea(g.en, a.en)) continue;
      const own = rates.some(r => r.governorate === g.en && r.area === a.en);
      if (own) continue;
      const from = inheritedAreaRate(asLike, placeKey(a.en), placeKey(g.en));
      if (!from) continue;
      extra.push({
        governorate: g.en,
        governorateAr: g.ar,
        area: a.en,
        areaAr: a.ar,
        deliveryFee: from.deliveryFee,
        freeShippingThreshold: from.freeShippingThreshold,
      } as R);
    }
  }
  return [...rates, ...extra];
}
