import { Prisma } from '@ebda/database';
import { storeDb, storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import { EGYPT_GOVERNORATES, ONE_DELIVERY_PRICE_MAX, REGION, zoneForAddress } from '@ebda/shared';

// ─── Pure fee resolver (no DB) ────────────────────────────────────────────────

interface AreaRate {
  area: string;
  governorate: string;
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
 * Pure function — no DB calls.
 *
 * Priority:
 *  1. Exact per-area rate (case-insensitive EN match on area name).
 *     When governorate is provided/non-empty, also matches rate.governorate
 *     case-insensitively to disambiguate same-named areas across governorates.
 *  2. Legacy ShippingZone match (`zoneForAddress`: whole folded names, area then governorate)
 *  3. Nothing matched → { shippingCost:0, freeShipping:false, matched:false, source:'none' }
 */
export function resolveShippingFee(
  rates: AreaRate[],
  zones: ZoneLike[],
  { governorate, area, orderTotal }: ResolveInput
): ResolvedShippingFee {
  // Priority 1 — per-area rate
  const activeRates = rates.filter(r => r.isActive);
  const matchedRate = activeRates.find(r => {
    const areaMatch = r.area.toLowerCase() === area.toLowerCase();
    if (!areaMatch) return false;
    // Governorate disambiguation: when caller supplies a non-empty governorate,
    // require it to match so same-named areas in different governorates resolve
    // to the correct rate (the same area name can exist in two governorates).
    if (governorate && governorate.trim() !== '') {
      return r.governorate.toLowerCase() === governorate.toLowerCase();
    }
    return true;
  });
  if (matchedRate) {
    const freeShipping =
      matchedRate.freeShippingThreshold != null && orderTotal >= matchedRate.freeShippingThreshold;
    return {
      shippingCost: freeShipping ? 0 : matchedRate.deliveryFee,
      freeShipping,
      matched: true,
      source: 'area-rate',
      matchedZone: null,
    };
  }

  // Priority 2 — legacy zone matching: the receipt's rule (`zoneForAddress`), so the
  // zone the shopper is charged for is the zone whose window the receipt promises.
  // Whole names after folding, area first, then governorate; never a substring
  // ("Victoria" is not "Tor"; B0-46 T15 carry 5).
  const matchedZone = zoneForAddress(
    { area, governorate },
    zones as Array<ZoneLike & { areas?: string[] | null; areasAr?: string[] | null }>
  );
  if (matchedZone) {
    const freeShipping =
      matchedZone.freeShippingThreshold != null && orderTotal >= matchedZone.freeShippingThreshold;
    return {
      shippingCost: freeShipping ? 0 : matchedZone.deliveryFee,
      freeShipping,
      matched: true,
      source: 'zone',
      matchedZone,
    };
  }

  // Priority 3 — nothing matched
  return {
    shippingCost: 0,
    freeShipping: false,
    matched: false,
    source: 'none',
    matchedZone: null,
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
    const onePrice =
      zones === 0 &&
      rates.length === ALL_AREAS.length &&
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
   * One transaction of upserts on the unique key: a double submit leaves one row per area.
   */
  static async setOneDeliveryPrice(storeId: string, feeMinor: number): Promise<DeliveryChoice> {
    if (!Number.isSafeInteger(feeMinor) || feeMinor < 0 || feeMinor > ONE_DELIVERY_PRICE_MAX) {
      throw new AppError(400, 'INVALID_DELIVERY_FEE', 'The delivery price is not valid');
    }
    if ((await this.deliveryChoice(storeId)).mode === 'custom') {
      throw new AppError(
        409,
        'DELIVERY_SET_IN_SETTINGS',
        'This store already has delivery prices. Change them in shipping settings.'
      );
    }
    await this.saveAreaRates(
      storeId,
      ALL_AREAS.map((a, position) => ({
        country: REGION.countryName.en,
        countryAr: REGION.countryName.ar,
        ...a,
        deliveryFee: feeMinor,
        position,
      }))
    );
    return this.deliveryChoice(storeId);
  }

  /**
   * THE save of area rates: "Save" and the "one price" card in shipping settings (`PUT .../area-rates/bulk`) and the setup
   * question. Upserts on the unique key in one transaction; a rate that is not sent stays as it is. Fees are integer piasters.
   */
  static async saveAreaRates(storeId: string, rates: AreaRateInput[]): Promise<void> {
    const w = await storeWriter(storeId);
    await w.$transaction(
      rates.map(rate => {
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
      })
    );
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
    const db = await storeDb(storeId);
    const w = await storeWriter(storeId);
    const rate = await w.shippingAreaRate.updateMany({ where: { id, storeId }, data });
    if (rate.count === 0) return null;
    return db.shippingAreaRate.findFirst({ where: { id, storeId } });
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

  static async create(storeId: string, data: CreateShippingZoneData) {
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

    return zone;
  }

  static async update(storeId: string, zoneId: string, data: UpdateShippingZoneData) {
    const w = await storeWriter(storeId);
    await this.getById(storeId, zoneId);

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

    return zone;
  }

  static async delete(storeId: string, zoneId: string) {
    const w = await storeWriter(storeId);
    await this.getById(storeId, zoneId);

    await w.shippingZone.delete({
      where: { id: zoneId, storeId },
    });
  }

  static async toggleActive(storeId: string, zoneId: string) {
    const w = await storeWriter(storeId);
    const zone = await this.getById(storeId, zoneId);

    const updatedZone = await w.shippingZone.update({
      where: { id: zoneId, storeId },
      data: { isActive: !zone.isActive },
    });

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

    return this.list(storeId);
  }

  /**
   * Calculate shipping cost for an order based on delivery area.
   *
   * Fee resolution priority:
   *  1. Exact per-area ShippingAreaRate (case-insensitive EN match)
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
    const [zones, areaRates] = await Promise.all([
      db.shippingZone.findMany({
        where: { storeId, isActive: true },
        orderBy: { position: 'asc' },
      }),
      db.shippingAreaRate.findMany({
        where: { storeId, isActive: true },
      }),
    ]);

    // Try the priority resolver (area-rate → zone match)
    const resolved = resolveShippingFee(areaRates, zones, {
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
    if (areaRates.length === 0 && zones.length > 0) {
      const fallbackZone = zones[0];
      const freeShipping =
        fallbackZone.freeShippingThreshold != null &&
        orderTotal >= fallbackZone.freeShippingThreshold;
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
