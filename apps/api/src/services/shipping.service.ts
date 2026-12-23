import { Prisma } from '@ebda/database';
import { storeDb, storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import { purgeShopShipping } from '../lib/shop-purge';
import {
  EGYPT_GOVERNORATES,
  isAddedArea,
  isCatchAllZone,
  matchAreaPrice,
  ONE_DELIVERY_PRICE_MAX,
  reachesFreeOver,
  REGION,
  zoneForAddress,
} from '@ebda/shared';

// ─── Pure fee resolver (no DB) ────────────────────────────────────────────────

interface AreaRate {
  area: string;
  areaAr?: string | null;
  governorate: string;
  governorateAr?: string | null;
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: boolean;
}

interface ZoneLike {
  areas: string[] | unknown;
  deliveryFee: number;
  freeShippingThreshold: number | null;
}

interface ResolveInput {
  governorate: string;
  area: string;
  orderTotal: number;
}

export interface ResolvedShippingFee {
  shippingCost: number;
  freeShipping: boolean;
  matched: boolean;
  source: 'area-rate' | 'zone' | 'none';
  /** The matched ZoneLike object when source==='zone'; null otherwise. */
  matchedZone: ZoneLike | null;
}

/**
 * Pure function, no DB calls. `matchAreaPrice` (shared with the StoreDO engine) decides which area rate or zone the address
 * gets; this only prices it. Nothing matched: { shippingCost: 0, freeShipping: false, matched: false, source: 'none' }.
 */
export function resolveShippingFee(
  rates: AreaRate[],
  zones: ZoneLike[],
  { governorate, area, orderTotal }: ResolveInput
): ResolvedShippingFee {
  const address = { area, governorate };
  const hit = matchAreaPrice(rates, zones, address, () =>
    // The receipt's rule (`zoneForAddress`), so the zone the shopper is charged for is the zone whose window the receipt
    // promises. Whole names after folding, area first, then governorate; never a substring ("Victoria" is not "Tor";
    // B0-46 T15 carry 5).
    zoneForAddress(
      address,
      zones as Array<ZoneLike & { areas?: string[] | null; areasAr?: string[] | null }>
    )
  );
  if (!hit) {
    return {
      shippingCost: 0,
      freeShipping: false,
      matched: false,
      source: 'none',
      matchedZone: null,
    };
  }
  const price = 'rate' in hit ? hit.rate : hit.zone;
  const freeShipping = reachesFreeOver(price.freeShippingThreshold, orderTotal);
  return {
    shippingCost: freeShipping ? 0 : price.deliveryFee,
    freeShipping,
    matched: true,
    source: 'rate' in hit ? 'area-rate' : 'zone',
    matchedZone: 'zone' in hit ? hit.zone : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────

interface CreateShippingZoneData {
  name: string;
  nameAr?: string;
  areas: string[];
  areasAr?: string[];
  deliveryFee: number;
  freeShippingThreshold?: number;
  estimatedDays?: number;
  estimatedDaysMin?: number;
  estimatedDaysMax?: number;
  position?: number;
  isActive?: boolean;
}

type UpdateShippingZoneData = Partial<CreateShippingZoneData>;

interface ListShippingZonesOptions {
  page?: number;
  limit?: number;
  isActive?: boolean;
}

/** What setup shows for the delivery question. Fees are integer piasters. */
export type DeliveryChoice =
  | { mode: 'none' | 'free' | 'custom' }
  | { mode: 'one_price'; feeMinor: number };

const sameDeliveryChoice = (a: DeliveryChoice, b: DeliveryChoice) =>
  a.mode === b.mode &&
  (a.mode !== 'one_price' || b.mode !== 'one_price' || a.feeMinor === b.feeMinor);

/** Setup's answer is refused because the store holds another one; `details.current` is what it holds. */
const deliveryChanged = (current: DeliveryChoice) =>
  current.mode === 'custom'
    ? new AppError(
        409,
        'DELIVERY_SET_IN_SETTINGS',
        'This store already has delivery prices. Change them in shipping settings.'
      )
    : new AppError(
        409,
        'DELIVERY_PRICE_CHANGED',
        'The delivery price was changed after this page was opened. Nothing was saved.',
        {
          current,
          messageEn:
            'The delivery price was changed after this page was opened. Nothing was saved.',
          messageAr: 'سعر التوصيل اتغيّر بعد ما فتحت الصفحة، فاللي كتبته متحفظش.',
        }
      );

const refuse = (code: string, messageEn: string, messageAr: string) =>
  new AppError(400, code, messageEn, { messageEn, messageAr });

/** Every write of a "free over" amount: above 0, or none (`freeOverAmount` says why 0 is not an amount). */
function checkFreeOver(threshold: number | null | undefined): void {
  if (threshold == null || (Number.isSafeInteger(threshold) && threshold > 0)) return;
  throw refuse(
    'INVALID_FREE_OVER',
    'The free delivery amount must be above 0. Leave it empty for none, or set the delivery price to 0 for free delivery.',
    'مبلغ الشحن المجاني لازم يكون أكبر من 0. سيبه فاضي لو مش عايزه، أو خلّي سعر التوصيل 0 لو التوصيل مجاني.'
  );
}

/** An area that is off with a price of 0 was never priced: switching it on needs a price, or a 0 sent on purpose. */
export const areaNeedsPrice = () =>
  refuse(
    'DELIVERY_FEE_REQUIRED',
    'This area has no delivery price. Send the price too, or 0 if delivery there is free.',
    'المنطقة دي من غير سعر توصيل. اكتب السعر كمان، أو 0 لو التوصيل هناك مجاني.'
  );

interface AreaRateInput {
  country: string;
  countryAr: string;
  governorate: string;
  governorateAr: string;
  area: string;
  areaAr: string;
  deliveryFee: number;
  freeShippingThreshold?: number | null;
  isActive?: boolean;
  position?: number;
}

/** Most operations one StoreDO write batch may hold (packages/repo/src/rpc/writes.ts `checkMutation`). */
const DO_BATCH_MAX = 200;

const ALL_AREAS = EGYPT_GOVERNORATES.flatMap(g =>
  g.areas.map(a => ({ governorate: g.en, governorateAr: g.ar, area: a.en, areaAr: a.ar }))
);

export class ShippingService {
  /**
   * What the owner decided about delivery, for the setup question (DELIVERY-PRICE-BEFORE-OPEN-1): nothing yet, one price
   * everywhere, free everywhere, or prices set in settings (`custom`: a zone, a free-over amount, different prices, a
   * closed area, an area of the owner's own). Setup never writes over `custom`.
   */
  static async deliveryChoice(storeId: string): Promise<DeliveryChoice> {
    const db = await storeDb(storeId);
    const [zones, rates] = await Promise.all([
      // only what checkout uses (and the opening check counts): a switched-off price is not an answer
      db.shippingZone.count({ where: { storeId, isActive: true } }),
      db.shippingAreaRate.findMany({ where: { storeId, isActive: true } }),
    ]);
    if (zones === 0 && rates.length === 0) return { mode: 'none' };
    const known = new Set(ALL_AREAS.map(a => `${a.governorate}|${a.area}`));
    const fee = rates[0]?.deliveryFee;
    // Every area the list had when the store was priced must be there; an area added to the list since (EGYPT-CITIES-1)
    // may be missing, so a store that was one price stays one price after the list grows.
    const priced = new Set(rates.map(r => `${r.governorate}|${r.area}`));
    const baselineCovered = ALL_AREAS.every(
      a => isAddedArea(a.governorate, a.area) || priced.has(`${a.governorate}|${a.area}`)
    );
    const onePrice =
      zones === 0 &&
      baselineCovered &&
      rates.every(
        r =>
          r.deliveryFee === fee &&
          r.freeShippingThreshold == null &&
          r.country === REGION.countryName.en &&
          known.has(`${r.governorate}|${r.area}`)
      );
    if (!onePrice || fee === undefined) return { mode: 'custom' };
    return fee === 0 ? { mode: 'free' } : { mode: 'one_price', feeMinor: fee };
  }

  /**
   * The setup answer: one price (integer piasters) or free (an explicit 0) for all of Egypt. It writes the SAME rows as the
   * "one price" card in shipping settings, one area rate per area, so checkout needs no new money code and a governorate
   * price set later changes only its own rows. NOT one country-wide zone: once a store has any area rate, an address
   * without its own rate is refused, so the first governorate price would have closed the rest of the country.
   *
   * `loaded` is what the setup page showed. When the store holds something else by now (changed in settings, another tab), the
   * answer is refused with the current choice. The write repeats that condition (only rows still at the loaded price, or only
   * rows that do not exist yet), so a settings save in between is not written over either. The same answer twice is fine.
   */
  static async setOneDeliveryPrice(
    storeId: string,
    feeMinor: number,
    loaded: DeliveryChoice = { mode: 'none' }
  ): Promise<DeliveryChoice> {
    if (!Number.isSafeInteger(feeMinor) || feeMinor < 0 || feeMinor > ONE_DELIVERY_PRICE_MAX) {
      throw new AppError(400, 'INVALID_DELIVERY_FEE', 'The delivery price is not valid');
    }
    const answer: DeliveryChoice =
      feeMinor === 0 ? { mode: 'free' } : { mode: 'one_price', feeMinor };
    const current = await this.deliveryChoice(storeId);
    if (sameDeliveryChoice(current, answer)) return current;
    if (current.mode === 'custom' || !sameDeliveryChoice(current, loaded))
      throw deliveryChanged(current);

    const w = await storeWriter(storeId);
    if (current.mode !== 'none') {
      await w.shippingAreaRate.updateMany({
        where: {
          storeId,
          isActive: true,
          deliveryFee: current.mode === 'one_price' ? current.feeMinor : 0,
          freeShippingThreshold: null,
        },
        data: { deliveryFee: feeMinor },
      });
    } else {
      const rows = ALL_AREAS.map((a, position) => ({
        country: REGION.countryName.en,
        countryAr: REGION.countryName.ar,
        ...a,
        deliveryFee: feeMinor,
        position,
      }));
      // rates that are all switched off are switched on again with the new price
      const switchedOff = await (
        await storeDb(storeId)
      ).shippingAreaRate.count({ where: { storeId } });
      if (switchedOff > 0) await this.saveAreaRates(storeId, rows);
      else
        await w.shippingAreaRate.createMany({
          data: rows.map(r => ({ storeId, ...r })),
          skipDuplicates: true,
        });
    }
    await purgeShopShipping(storeId);
    const saved = await this.deliveryChoice(storeId);
    if (!sameDeliveryChoice(saved, answer)) throw deliveryChanged(saved);
    return saved;
  }

  /**
   * The save of area rates in shipping settings: "Save" and the "one price" card (`PUT .../area-rates/bulk`). Upserts on the unique key in one transaction; a rate that is not sent stays as it is. Fees are integer piasters.
   */
  static async saveAreaRates(storeId: string, rates: AreaRateInput[]): Promise<void> {
    for (const rate of rates) checkFreeOver(rate.freeShippingThreshold);
    const w = await storeWriter(storeId);
    const ops = rates.map(rate => {
      const { country, governorate, area } = rate;
      const values = {
        countryAr: rate.countryAr,
        governorateAr: rate.governorateAr,
        areaAr: rate.areaAr,
        deliveryFee: rate.deliveryFee,
        freeShippingThreshold: rate.freeShippingThreshold ?? null,
        isActive: rate.isActive ?? true,
        position: rate.position ?? 0,
      };
      return w.shippingAreaRate.upsert({
        where: { storeId_country_governorate_area: { storeId, country, governorate, area } },
        create: { storeId, country, governorate, area, ...values },
        update: values,
      });
    });
    // The StoreDO refuses a batch of more than 200 operations (`checkMutation`, packages/repo/src/rpc/writes.ts), and the list
    // of areas is now ~370 (EGYPT-CITIES-1): "save all" and "one price for all of Egypt" go in transactions of at most 200.
    // Every statement is an upsert on the unique key, so a retry after a failed chunk writes the same rows again.
    for (let i = 0; i < ops.length; i += DO_BATCH_MAX)
      await w.$transaction(ops.slice(i, i + DO_BATCH_MAX));
    await purgeShopShipping(storeId);
  }

  /**
   * Area rates of THIS store by id (the screen's own rows). Fees are integer piasters. A foreign id is simply absent from the result
   * (store-scoped read), so a caller that needs every id to exist compares lengths. Used by the assistant `shipping_rate_set` tool.
   */
  static async getAreaRatesByIds(storeId: string, ids: string[]) {
    const db = await storeDb(storeId);
    return db.shippingAreaRate.findMany({
      where: { storeId, id: { in: ids } },
      orderBy: [{ position: 'asc' }, { governorate: 'asc' }, { area: 'asc' }],
    });
  }

  /**
   * Every area rate of THIS store, in the order the shipping screen lists them (fees are integer piasters). The read the assistant
   * `delivery_rates` tool answers "how much is shipping" from; store-scoped by the query layer.
   */
  static async listAreaRates(storeId: string) {
    const db = await storeDb(storeId);
    return db.shippingAreaRate.findMany({
      where: { storeId },
      orderBy: [{ position: 'asc' }, { governorate: 'asc' }, { area: 'asc' }],
    });
  }

  /**
   * Partial update of ONE area rate (fees in piasters), scoped to the store. Returns the updated row, or null when the id is not this
   * store's. The single writer of `PATCH /:storeId/shipping/area-rates/:id` and of the assistant `shipping_rate_set` tool.
   */
  static async updateAreaRate(
    storeId: string,
    id: string,
    data: {
      deliveryFee?: number;
      freeShippingThreshold?: number | null;
      isActive?: boolean;
      [k: string]: unknown;
    }
  ) {
    checkFreeOver(data.freeShippingThreshold);
    const db = await storeDb(storeId);
    const w = await storeWriter(storeId);
    const needsPrice = data.isActive === true && data.deliveryFee === undefined;
    const { count } = await w.shippingAreaRate.updateMany({
      where: {
        id,
        storeId,
        ...(needsPrice ? { OR: [{ isActive: true }, { deliveryFee: { gt: 0 } }] } : {}),
      },
      data,
    });
    if (count > 0) await purgeShopShipping(storeId);
    const rate = await db.shippingAreaRate.findFirst({ where: { id, storeId } });
    if (count > 0) return rate;
    if (rate && needsPrice) throw areaNeedsPrice();
    return null;
  }

  static async list(storeId: string, options: ListShippingZonesOptions = {}) {
    const db = await storeDb(storeId);
    const { page = 1, limit = 50, isActive } = options;
    const skip = (page - 1) * limit;

    const where: Prisma.ShippingZoneWhereInput = { storeId };

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    const [zones, total] = await Promise.all([
      db.shippingZone.findMany({
        where,
        skip,
        take: limit,
        orderBy: { position: 'asc' },
      }),
      db.shippingZone.count({ where }),
    ]);

    return {
      zones,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  static async getById(storeId: string, zoneId: string) {
    const db = await storeDb(storeId);
    const zone = await db.shippingZone.findFirst({
      where: { id: zoneId, storeId },
    });

    if (!zone) {
      throw new AppError(404, 'NOT_FOUND', 'Shipping zone not found');
    }

    return zone;
  }

  /** ZONE-REST-OF-EGYPT-1: a store has at most ONE zone with no areas (the "rest of Egypt" price). */
  private static async assertOneAreaLessZone(
    storeId: string,
    areas: string[] | undefined,
    areasAr: string[] | undefined,
    exceptId?: string
  ) {
    if ((areas ?? []).length > 0 || (areasAr ?? []).length > 0) return;
    const db = await storeDb(storeId);
    const zones = await db.shippingZone.findMany({ where: { storeId } });
    if (
      zones.some(
        z =>
          z.id !== exceptId &&
          ((z.areas as string[] | null) ?? []).length === 0 &&
          ((z.areasAr as string[] | null) ?? []).length === 0
      )
    )
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'A store can have only one zone without areas (the rest-of-Egypt price)'
      );
  }

  static async create(storeId: string, data: CreateShippingZoneData) {
    checkFreeOver(data.freeShippingThreshold);
    await this.assertOneAreaLessZone(storeId, data.areas, data.areasAr);
    const db = await storeDb(storeId);
    const w = await storeWriter(storeId);
    // Get the highest position for this store
    const maxPosition = await db.shippingZone.aggregate({
      where: { storeId },
      _max: { position: true },
    });

    const zone = await w.shippingZone.create({
      data: {
        storeId,
        name: data.name,
        nameAr: data.nameAr,
        areas: data.areas,
        areasAr: data.areasAr || [],
        deliveryFee: data.deliveryFee,
        freeShippingThreshold: data.freeShippingThreshold,
        estimatedDays: data.estimatedDays,
        estimatedDaysMin: data.estimatedDaysMin,
        estimatedDaysMax: data.estimatedDaysMax,
        position: data.position ?? (maxPosition._max.position || 0) + 1,
        isActive: data.isActive ?? true,
      },
    });

    await purgeShopShipping(storeId);
    return zone;
  }

  static async update(storeId: string, zoneId: string, data: UpdateShippingZoneData) {
    checkFreeOver(data.freeShippingThreshold);
    const w = await storeWriter(storeId);
    const current = await this.getById(storeId, zoneId);
    if (data.areas !== undefined || data.areasAr !== undefined)
      await this.assertOneAreaLessZone(
        storeId,
        data.areas ?? (current.areas as string[] | null) ?? [],
        data.areasAr ?? (current.areasAr as string[] | null) ?? [],
        zoneId
      );

    const zone = await w.shippingZone.update({
      where: { id: zoneId, storeId },
      data: {
        name: data.name,
        nameAr: data.nameAr,
        areas: data.areas,
        areasAr: data.areasAr,
        deliveryFee: data.deliveryFee,
        freeShippingThreshold: data.freeShippingThreshold,
        estimatedDays: data.estimatedDays,
        estimatedDaysMin: data.estimatedDaysMin,
        estimatedDaysMax: data.estimatedDaysMax,
        position: data.position,
        isActive: data.isActive,
      },
    });

    await purgeShopShipping(storeId);
    return zone;
  }

  static async delete(storeId: string, zoneId: string) {
    const w = await storeWriter(storeId);
    await this.getById(storeId, zoneId);

    await w.shippingZone.delete({
      where: { id: zoneId, storeId },
    });
    await purgeShopShipping(storeId);
  }

  static async toggleActive(storeId: string, zoneId: string) {
    const w = await storeWriter(storeId);
    const zone = await this.getById(storeId, zoneId);

    const updatedZone = await w.shippingZone.update({
      where: { id: zoneId, storeId },
      data: { isActive: !zone.isActive },
    });

    await purgeShopShipping(storeId);
    return updatedZone;
  }

  static async reorder(storeId: string, zoneIds: string[]) {
    const db = await storeDb(storeId);
    const w = await storeWriter(storeId);
    // Verify all zones belong to this store
    const zones = await db.shippingZone.findMany({
      where: { storeId, id: { in: zoneIds } },
    });

    if (zones.length !== zoneIds.length) {
      throw new AppError(400, 'INVALID_ZONES', 'Some shipping zones not found');
    }

    // Update positions
    await w.$transaction(
      zoneIds.map((id, index) =>
        w.shippingZone.update({
          where: { id, storeId },
          data: { position: index },
        })
      )
    );

    await purgeShopShipping(storeId);
    return this.list(storeId);
  }

  /**
   * Calculate shipping cost for an order based on delivery area.
   *
   * Fee resolution priority:
   *  1. Per-area ShippingAreaRate, matched by `matchAreaPrice` (its comment has the order)
   *  2. Legacy ShippingZone, matched by WHOLE place name after folding, area first then
   *     governorate (`zoneForAddress`, Ruling FU46-13)
   *  3. Fallback to first zone when no area rates exist (legacy behaviour, unchanged)
   *  4. Nothing matched → shippingCost:0, no zone
   *
   * The `governorate` parameter is optional for backward compatibility.
   * Existing callers that only pass (storeId, area, orderTotal) continue to work.
   */
  static async calculateShipping(
    storeId: string,
    area: string,
    orderTotal: number,
    governorate?: string
  ) {
    const db = await storeDb(storeId);
    // Fetch active zones and per-area rates in parallel
    const [zones, allRates] = await Promise.all([
      db.shippingZone.findMany({
        where: { storeId, isActive: true },
        orderBy: { position: 'asc' },
      }),
      // the switched-off rates too: an area the owner closed must not take another area's price
      db.shippingAreaRate.findMany({ where: { storeId } }),
    ]);
    const areaRates = allRates.filter(r => r.isActive);

    // Try the priority resolver (area-rate → zone match)
    const resolved = resolveShippingFee(allRates, zones, {
      governorate: governorate ?? '',
      area,
      orderTotal,
    });

    if (resolved.matched) {
      if (resolved.source === 'area-rate') {
        // No zone metadata for area-rate resolution
        return {
          matched: true,
          storeHasAreaRates: areaRates.length > 0,
          // C3: the store has no delivery rates at all. Callers must NOT present this as free shipping.
          noRatesConfigured: zones.length === 0 && areaRates.length === 0,
          zone: null,
          shippingCost: resolved.shippingCost,
          freeShipping: resolved.freeShipping,
          estimatedDays: null,
          estimatedDaysMin: null,
          estimatedDaysMax: null,
        };
      }

      // source === 'zone' — resolver already captured the matched zone object
      const matchedZone = resolved.matchedZone as (typeof zones)[0];
      return {
        matched: true,
        storeHasAreaRates: areaRates.length > 0,
        // C3: the store has no delivery rates at all. Callers must NOT present this as free shipping.
        noRatesConfigured: zones.length === 0 && areaRates.length === 0,
        zone: {
          id: matchedZone.id,
          name: matchedZone.name,
          nameAr: matchedZone.nameAr,
        },
        shippingCost: resolved.shippingCost,
        freeShipping: resolved.freeShipping,
        estimatedDays: matchedZone.estimatedDays,
        estimatedDaysMin: matchedZone.estimatedDaysMin,
        estimatedDaysMax: matchedZone.estimatedDaysMax,
      };
    }

    // No area rates exist and no zone matched the area — apply the legacy
    // fallback-to-first-zone behaviour ONLY when no area rates are configured
    // (preserves existing behaviour for stores with zones only).
    // Found-money 3361: only a zone that lists NO areas (the owner's "everywhere" zone) may take an address nothing
    // matched. A shop whose zones all name areas used to charge the FIRST zone's price to any other address.
    const catchAllZone = zones.find(z =>
      isCatchAllZone({ areas: z.areas as string[] | null, areasAr: z.areasAr as string[] | null })
    );
    if (areaRates.length === 0 && catchAllZone) {
      const fallbackZone = catchAllZone;
      const freeShipping = reachesFreeOver(fallbackZone.freeShippingThreshold, orderTotal);
      return {
        matched: true,
        storeHasAreaRates: false,
        // C3: the store has no delivery rates at all. Callers must NOT present this as free shipping.
        noRatesConfigured: zones.length === 0 && areaRates.length === 0,
        zone: {
          id: fallbackZone.id,
          name: fallbackZone.name,
          nameAr: fallbackZone.nameAr,
        },
        shippingCost: freeShipping ? 0 : fallbackZone.deliveryFee,
        freeShipping,
        estimatedDays: fallbackZone.estimatedDays,
        estimatedDaysMin: fallbackZone.estimatedDaysMin,
        estimatedDaysMax: fallbackZone.estimatedDaysMax,
      };
    }

    // Nothing matched
    return {
      matched: false,
      storeHasAreaRates: areaRates.length > 0,
      storeHasZones: zones.length > 0,
      // C3: the store has no delivery rates at all. Callers must NOT present this as free shipping.
      noRatesConfigured: zones.length === 0 && areaRates.length === 0,
      zone: null,
      shippingCost: 0,
      freeShipping: false,
      estimatedDays: null,
      estimatedDaysMin: null,
      estimatedDaysMax: null,
    };
  }

  /**
   * Get public shipping zones for storefront
   */
  static async getPublicZones(storeId: string) {
    const db = await storeDb(storeId);
    const zones = await db.shippingZone.findMany({
      where: { storeId, isActive: true },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        name: true,
        nameAr: true,
        areas: true,
        areasAr: true,
        deliveryFee: true,
        freeShippingThreshold: true,
        estimatedDays: true,
        estimatedDaysMin: true,
        estimatedDaysMax: true,
      },
    });

    return zones;
  }
}
