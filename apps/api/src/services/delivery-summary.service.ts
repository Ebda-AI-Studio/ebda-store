/**
 * What delivery costs, said BEFORE the checkout: the product page, the cart and the shipping page read this one answer.
 *
 * Every figure comes from `resolveShippingFee`, the resolver the checkout and the order use, run over the places the checkout
 * offers. Nothing here prices on its own, so the cart cannot promise a price the order does not charge
 * (apps/api/workers-test/delivery-summary.test.ts compares the three through a real order). Fees are integer piasters.
 */
import { computeOrderAmounts, EGYPT_GOVERNORATES } from '@ebda/shared';
import { resolveActiveTaxRate } from '../lib/order-tax';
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
  /** Only for a cart: the VAT the order charges now. The shop's stored page can be minutes behind a change of the owner. */
  vat?: { ratePercent: number; includedInPrice: boolean };
  /** Only for a cart of a shop that adds VAT on top: what delivery adds to the order total, its VAT included. */
  withVat?: { min: number; max: number };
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
function summarizeDelivery(
  rates: Rate[],
  zones: Zone[],
  opts: { orderTotal: number; governorate?: string; area?: string; detail?: boolean }
): DeliverySummary {
  const { orderTotal } = opts;
  const active = rates.filter(r => r.isActive);
  if (active.length === 0 && zones.length === 0)
    return { state: 'unset', everywhere: false, governorate: null, ...NO_FIGURES };

  // What the checkout lets a shopper pick: with area prices only the priced areas (a zone prices nothing there), else our list.
  const offered: Place[] =
    active.length > 0
      ? active.map(r => ({
          governorate: r.governorate,
          governorateAr: r.governorateAr || r.governorate,
          area: r.area,
        }))
      : LISTED;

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
    return {
      place,
      price: priceOf(exact ? [exact] : rates, exact ? [] : zones, place, orderTotal),
    };
  });
  const served = new Set(results.flatMap(r => (r.price ? [keyOf(r.place)] : [])));
  const servesAll = (governorate?: string) =>
    LISTED.every(
      p => (governorate && lower(p.governorate) !== lower(governorate)) || served.has(keyOf(p))
    );
  const prices = results.flatMap(r => (r.price ? [r.price] : []));
  if (prices.length === 0)
    return { state: 'unavailable', everywhere: false, governorate: own, ...NO_FIGURES };

  const all = figures(prices, orderTotal);
  const summary: DeliverySummary = {
    state: all.minFee !== all.maxFee ? 'range' : all.maxFee === 0 ? 'free' : 'one',
    everywhere: servesAll(known?.governorate),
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
          allAreas: servesAll(first.place.governorate),
          ...figures(own, orderTotal),
        },
      ];
    });
  }
  return summary;
}

export async function getDeliverySummary(
  storeId: string,
  opts: {
    orderTotal: number;
    discount?: number;
    governorate?: string;
    area?: string;
    detail?: boolean;
  }
): Promise<DeliverySummary> {
  const db = await storeDb(storeId);
  const [zones, rates, vat] = await Promise.all([
    db.shippingZone.findMany({ where: { storeId, isActive: true }, orderBy: { position: 'asc' } }),
    db.shippingAreaRate.findMany({ where: { storeId }, orderBy: { position: 'asc' } }),
    opts.orderTotal > 0 ? resolveActiveTaxRate(storeId) : null,
  ]);
  const summary = summarizeDelivery(rates, zones, opts);
  if (!vat) return summary;
  summary.vat = { ratePercent: vat.ratePercent, includedInPrice: vat.includedInPrice };
  if (vat.ratePercent <= 0 || vat.includedInPrice || summary.maxFee === 0) return summary;
  // The order's own total with this delivery minus the one without it: VAT is rounded once on the whole order, so the VAT of the fee
  // alone could be a piaster off.
  const totalWith = (shipping: number) =>
    computeOrderAmounts({
      subtotal: opts.orderTotal,
      discount: opts.discount ?? 0,
      shipping,
      ratePercent: vat.ratePercent,
      includedInPrice: false,
    }).total;
  const adds = (fee: number) => totalWith(fee) - totalWith(0);
  return { ...summary, withVat: { min: adds(summary.minFee), max: adds(summary.maxFee) } };
}

/**
 * A delivery of 0 on an order is "free" only when the shop gave a price: a shop without one also stores 0, and may still ask for a
 * fee. The order keeps no mark of it, so this looks for an active price that already existed when the order was placed: a price the
 * owner adds later does not turn an old order into "free". A free-delivery coupon (its code with a discount of 0) is free.
 */
export async function orderDeliveryUnset(
  storeId: string,
  order: {
    shipping: number;
    couponCode: string | null;
    couponDiscount: number;
    createdAt: Date | string;
  }
): Promise<boolean> {
  if (order.shipping !== 0 || (order.couponCode && order.couponDiscount === 0)) return false;
  const db = await storeDb(storeId);
  const where = { storeId, isActive: true, createdAt: { lte: new Date(order.createdAt) } };
  const [zone, rate] = await Promise.all([
    db.shippingZone.findFirst({ where, select: { id: true } }),
    db.shippingAreaRate.findFirst({ where, select: { id: true } }),
  ]);
  return !zone && !rate;
}
