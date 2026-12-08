/**
 * What delivery costs, said BEFORE the checkout: the product page, the cart and the shipping page read this one answer.
 *
 * Every figure comes from `resolveShippingFee`, the resolver the checkout and the order use, run over the places the checkout
 * offers. Nothing here prices on its own, so the cart cannot promise a price the order does not charge
 * (apps/api/workers-test/delivery-summary.test.ts compares the three through a real order). Fees are integer piasters.
 */
import { EGYPT_GOVERNORATES } from '@ebda/shared';
import { storeDb } from '../lib/repo-factory';
import { resolveShippingFee } from './shipping.service';

interface Rate {
  area: string;
  areaAr?: string | null;
  governorate: string;
  governorateAr?: string | null;
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: boolean;
}

interface Zone {
  areas: unknown;
  areasAr?: unknown;
  deliveryFee: number;
  freeShippingThreshold: number | null;
}

interface Place {
  governorate: string;
  governorateAr: string;
  area: string;
}

/** The price of one place for this order total; `freeOver` is the order amount from which it is free. */
interface PlacePrice {
  cost: number;
  freeOver: number | null;
}

interface Figures {
  /** Lowest and highest delivery price for this order total. */
  minFee: number;
  maxFee: number;
  /** Set only when every place that costs something becomes free at the same amount. */
  freeOver: { amount: number; missing: number } | null;
}

export interface DeliverySummary extends Figures {
  /**
   * unset: the store has no delivery price at all (never shown as free). unavailable: the shopper's own place is not delivered.
   * free / one: every delivered place costs the same. range: it depends on the place.
   */
  state: 'unset' | 'unavailable' | 'free' | 'one' | 'range';
  /** False when the checkout would refuse some places of Egypt. */
  everywhere: boolean;
  /** The governorate these figures are for, when the shopper's is known; null = all places. */
  governorate: { en: string; ar: string } | null;
  /** Per governorate, only when asked for (the shipping page) and only for a store with area prices; zones have their own list. */
  governorates?: Array<{ en: string; ar: string; allAreas: boolean } & Figures>;
}

const NO_FIGURES: Figures = { minFee: 0, maxFee: 0, freeOver: null };
const lower = (s: string) => s.trim().toLowerCase();
const keyOf = (p: { governorate: string; area: string }) =>
  `${lower(p.governorate)}|${lower(p.area)}`;

const LISTED: Place[] = EGYPT_GOVERNORATES.flatMap(g =>
  g.areas.map(a => ({ governorate: g.en, governorateAr: g.ar, area: a.en }))
);

/** One address, priced as `ShippingService.calculateShipping` does, with its fallback to the first zone. null = refused. */
function priceOf(rates: Rate[], zones: Zone[], place: Place, orderTotal: number) {
  const input = { governorate: place.governorate, area: place.area, orderTotal };
  const exact = rates.find(r => r.isActive && keyOf(r) === keyOf(place));
  let hit = resolveShippingFee(exact ? [exact] : rates, exact ? [] : zones, input);
  if (!hit.matched && zones[0] && !rates.some(r => r.isActive)) {
    hit = resolveShippingFee([], [{ ...zones[0], areas: [place.area] }], input);
  }
  if (!hit.matched) return null;
  return {
    cost: hit.shippingCost,
    freeOver: (exact ?? hit.matchedZone)?.freeShippingThreshold ?? null,
  };
}

function figures(prices: PlacePrice[], orderTotal: number): Figures {
  if (prices.length === 0) return NO_FIGURES;
  const costs = prices.map(p => p.cost);
  const paid = prices.filter(p => p.cost > 0);
  const amount = paid[0]?.freeOver ?? null;
  return {
    minFee: Math.min(...costs),
    maxFee: Math.max(...costs),
    freeOver:
      amount !== null && paid.every(p => p.freeOver === amount)
        ? { amount, missing: Math.max(0, amount - orderTotal) }
        : null,
  };
}

/** Pure. `rates` holds the switched-off rows too: a closed area must not take another area's price. */
export function summarizeDelivery(
  rates: Rate[],
  zones: Zone[],
  opts: { orderTotal: number; governorate?: string; area?: string; detail?: boolean }
): DeliverySummary {
  const { orderTotal } = opts;
  const active = rates.filter(r => r.isActive);
  if (active.length === 0 && zones.length === 0)
    return { state: 'unset', everywhere: false, governorate: null, ...NO_FIGURES };

  // What the checkout offers: the owner's own areas, and our list (only governorates with a price, once there are area prices).
  const priced = new Set(active.map(keyOf));
  const open = new Set(active.map(r => lower(r.governorate)));
  const unpriced = LISTED.filter(p => !priced.has(keyOf(p)));
  const offered: Place[] = [
    ...active.map(r => ({
      governorate: r.governorate,
      governorateAr: r.governorateAr || r.governorate,
      area: r.area,
    })),
    ...unpriced.filter(p => open.size === 0 || open.has(lower(p.governorate))),
  ];

  const wanted = opts.governorate ? lower(opts.governorate) : '';
  const inGovernorate = wanted ? offered.filter(p => lower(p.governorate) === wanted) : [];
  const known = inGovernorate[0];
  const own = known ? { en: known.governorate, ar: known.governorateAr } : null;

  // A governorate of Egypt this shop does not serve at all: no price of another place. (A name nobody knows is ignored.)
  const unserved = wanted && !known ? LISTED.find(p => lower(p.governorate) === wanted) : undefined;
  if (unserved)
    return {
      state: 'unavailable',
      everywhere: false,
      governorate: { en: unserved.governorate, ar: unserved.governorateAr },
      ...NO_FIGURES,
    };

  // The shopper's own address: exactly the question the checkout asks.
  if (known && opts.area) {
    const price = priceOf(rates, zones, { ...known, area: opts.area }, orderTotal);
    if (!price) return { state: 'unavailable', everywhere: false, governorate: own, ...NO_FIGURES };
    return {
      state: price.cost === 0 ? 'free' : 'one',
      everywhere: true,
      governorate: own,
      ...figures([price], orderTotal),
    };
  }

  const byKey = new Map(active.map(r => [keyOf(r), r]));
  const results = (known ? inGovernorate : offered).map(place => {
    const exact = byKey.get(keyOf(place));
    // Without zones a place that has no price of its own can only share a price that is already in the list, or be refused.
    const price = exact
      ? priceOf([exact], [], place, orderTotal)
      : zones.length > 0
        ? priceOf(rates, zones, place, orderTotal)
        : null;
    return { place, price };
  });
  const prices = results.flatMap(r => (r.price ? [r.price] : []));
  if (prices.length === 0)
    return { state: 'unavailable', everywhere: false, governorate: own, ...NO_FIGURES };

  const all = figures(prices, orderTotal);
  const summary: DeliverySummary = {
    state: all.minFee !== all.maxFee ? 'range' : all.maxFee === 0 ? 'free' : 'one',
    everywhere:
      results.every(r => r.price !== null) && (known !== undefined || coversEgypt(offered)),
    governorate: own,
    ...all,
  };
  if (opts.detail && active.length > 0) {
    const groups = new Map<string, typeof results>();
    for (const r of results) {
      const key = lower(r.place.governorate);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    summary.governorates = [...groups.values()].flatMap(group => {
      const own = group.flatMap(r => (r.price ? [r.price] : []));
      const first = group[0];
      if (!first || own.length === 0) return [];
      return [
        {
          en: first.place.governorate,
          ar: first.place.governorateAr,
          allAreas: own.length === group.length,
          ...figures(own, orderTotal),
        },
      ];
    });
  }
  return summary;
}

function coversEgypt(offered: Place[]): boolean {
  const governorates = new Set(offered.map(p => lower(p.governorate)));
  return EGYPT_GOVERNORATES.every(g => governorates.has(lower(g.en)));
}

export async function getDeliverySummary(
  storeId: string,
  opts: { orderTotal: number; governorate?: string; area?: string; detail?: boolean }
): Promise<DeliverySummary> {
  const db = await storeDb(storeId);
  const [zones, rates] = await Promise.all([
    db.shippingZone.findMany({ where: { storeId, isActive: true }, orderBy: { position: 'asc' } }),
    db.shippingAreaRate.findMany({ where: { storeId }, orderBy: { position: 'asc' } }),
  ]);
  return summarizeDelivery(rates, zones, opts);
}
