/**
 * Automatic promotion CRUD — mirrors CouponService's shape minus code/usage
 * tracking (promotions apply automatically, there's no code to redeem), plus
 * the targeting fields (customer group, order minimums, product/category
 * scope) shared with coupons. Eligibility evaluation lives in the shared
 * targeting evaluator (Task 2), not here — this is persistence only.
 */
import { storeDb, storeWriter } from '../lib/repo-factory';
import { assertCustomerGroupInStore } from '../lib/customer-group-scope';
import { AppError } from '../middleware/error-handler';
import { searchNameIds } from './product-search.service';

/**
 * A promotion write must not sit behind the storefront's listing cache. The card offers and the PDP read the store's
 * live promotions, so a new or edited offer is invisible until the products tags are purged; before this the write
 * paths had no purge at all. It lives in the service, not a route: the admin routes AND the assistant's
 * marketing.promotions capability (whose undo is promotion_toggle) both come through these four write methods, and
 * only those four purge - a read (getById, and everything built on it) must not.
 * Imported lazily so this module keeps no load-time dependency on the cache layer.
 */
async function purgeStorefrontOffers(storeId: string): Promise<void> {
  const { purgeStorefrontProductsNow } = await import('../lib/public-cache.js');
  await purgeStorefrontProductsNow(storeId).catch(() => undefined);
}

interface CreatePromotionData {
  name: string;
  nameAr?: string | null;
  description?: string | null;
  descriptionAr?: string | null;
  type: 'percentage' | 'fixed' | 'free_shipping';
  value: number;
  buyOneGetOneFree?: boolean;
  buyOneGetOneMixProducts?: boolean;
  maxDiscount?: number | null;
  maxRedemptionsTotal?: number | null;
  maxRedemptionsPerCustomer?: number | null;
  priority?: number;
  isActive?: boolean;
  startsAt?: Date | null;
  expiresAt?: Date | null;
  customerGroupId?: string | null;
  firstOrderOnly?: boolean;
  minOrderAmount?: number | null;
  minQuantity?: number | null;
  scopeProductIds?: string[];
  scopeCategoryIds?: string[];
}

type UpdatePromotionData = Partial<CreatePromotionData>;

interface ListPromotionsOptions {
  page?: number;
  limit?: number;
  isActive?: boolean;
  search?: string;
}

export class PromotionService {
  static async list(storeId: string, options: ListPromotionsOptions = {}) {
    const { page = 1, limit = 20, isActive, search } = options;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = { storeId };

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    if (search) {
      // Arabic-normalised name + nameAr word-AND (product-search.service searchNameIds).
      where.id = { in: await searchNameIds('promotions', storeId, search) };
    }

    const [promotions, total] = await Promise.all([
      (await storeDb(storeId)).promotion.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
      }),
      (await storeDb(storeId)).promotion.count({ where }),
    ]);

    return {
      promotions,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  static async getById(storeId: string, promotionId: string) {
    const promotion = await (
      await storeDb(storeId)
    ).promotion.findFirst({
      where: { id: promotionId, storeId },
    });

    if (!promotion) {
      throw new AppError(404, 'NOT_FOUND', 'Promotion not found');
    }

    // A read does not purge: the admin detail view and the assistant's marketing.promotions read both come through
    // here, and purging on a read threw the storefront's listing cache away every time anyone opened a promotion.
    return promotion;
  }

  static async create(storeId: string, data: CreatePromotionData) {
    this.validatePromotion(
      data.type,
      data.value,
      data.buyOneGetOneFree ?? false,
      data.buyOneGetOneMixProducts ?? false,
      data.maxDiscount ?? null
    );
    await assertCustomerGroupInStore(storeId, data.customerGroupId); // BE:S-25

    const promotion = await (
      await storeWriter(storeId)
    ).promotion.create({
      data: {
        storeId,
        name: data.name,
        nameAr: data.nameAr,
        description: data.description,
        descriptionAr: data.descriptionAr,
        type: data.type,
        value: data.value,
        buyOneGetOneFree: data.buyOneGetOneFree ?? false,
        buyOneGetOneMixProducts: data.buyOneGetOneFree
          ? (data.buyOneGetOneMixProducts ?? false)
          : false,
        maxDiscount: data.buyOneGetOneFree ? null : data.maxDiscount,
        maxRedemptionsTotal: data.maxRedemptionsTotal ?? null,
        maxRedemptionsPerCustomer: data.maxRedemptionsPerCustomer ?? null,
        priority: data.priority ?? 0,
        isActive: data.isActive ?? true,
        startsAt: data.startsAt,
        expiresAt: data.expiresAt,
        customerGroupId: data.customerGroupId,
        firstOrderOnly: data.firstOrderOnly ?? false,
        minOrderAmount: data.minOrderAmount,
        minQuantity: data.minQuantity,
        scopeProductIds: data.scopeProductIds ?? [],
        scopeCategoryIds: data.scopeCategoryIds ?? [],
      },
    });

    await purgeStorefrontOffers(storeId);
    return promotion;
  }

  static async update(storeId: string, promotionId: string, data: UpdatePromotionData) {
    const existing = await this.getById(storeId, promotionId);

    // Validate the merged type/value — a partial update that only touches
    // one of the two must still be checked against the resulting pair, not
    // just the fields present in this request.
    const type = data.type ?? (existing.type as CreatePromotionData['type']);
    const value = data.value ?? existing.value;
    const buyOneGetOneFree = data.buyOneGetOneFree ?? existing.buyOneGetOneFree ?? false;
    const buyOneGetOneMixProducts =
      data.buyOneGetOneMixProducts ?? existing.buyOneGetOneMixProducts ?? false;
    const maxDiscount =
      data.maxDiscount !== undefined ? data.maxDiscount : (existing.maxDiscount ?? null);
    if (
      existing.buyOneGetOneFree &&
      data.buyOneGetOneFree === false &&
      (data.type === undefined || data.value === undefined)
    ) {
      throw new AppError(
        400,
        'INVALID_VALUE',
        'Disabling buy one, get one free requires an explicit discount type and value.'
      );
    }
    this.validatePromotion(type, value, buyOneGetOneFree, buyOneGetOneMixProducts, maxDiscount);
    await assertCustomerGroupInStore(storeId, data.customerGroupId); // BE:S-25

    const promotion = await (
      await storeWriter(storeId)
    ).promotion.update({
      where: { id: promotionId, storeId },
      data: {
        name: data.name,
        nameAr: data.nameAr,
        description: data.description,
        descriptionAr: data.descriptionAr,
        type: data.type,
        value: data.value,
        buyOneGetOneFree: data.buyOneGetOneFree,
        buyOneGetOneMixProducts:
          data.buyOneGetOneFree === false ? false : data.buyOneGetOneMixProducts,
        maxDiscount: data.maxDiscount,
        maxRedemptionsTotal: data.maxRedemptionsTotal,
        maxRedemptionsPerCustomer: data.maxRedemptionsPerCustomer,
        priority: data.priority,
        isActive: data.isActive,
        startsAt: data.startsAt,
        expiresAt: data.expiresAt,
        customerGroupId: data.customerGroupId,
        firstOrderOnly: data.firstOrderOnly,
        minOrderAmount: data.minOrderAmount,
        minQuantity: data.minQuantity,
        scopeProductIds: data.scopeProductIds,
        scopeCategoryIds: data.scopeCategoryIds,
      },
    });

    await purgeStorefrontOffers(storeId);
    return promotion;
  }

  static async delete(storeId: string, promotionId: string) {
    await this.getById(storeId, promotionId);

    await (
      await storeWriter(storeId)
    ).promotion.delete({
      where: { id: promotionId, storeId },
    });

    await purgeStorefrontOffers(storeId);
  }

  static async toggleActive(storeId: string, promotionId: string) {
    const promotion = await this.getById(storeId, promotionId);

    const updatedPromotion = await (
      await storeWriter(storeId)
    ).promotion.update({
      where: { id: promotionId, storeId },
      data: { isActive: !promotion.isActive },
    });

    await purgeStorefrontOffers(storeId);
    return updatedPromotion;
  }

  private static validatePromotion(
    type: string,
    value: number,
    buyOneGetOneFree: boolean,
    buyOneGetOneMixProducts: boolean,
    maxDiscount: number | null
  ) {
    if (!buyOneGetOneFree && buyOneGetOneMixProducts) {
      throw new AppError(
        400,
        'INVALID_VALUE',
        'Mixing products while pairing is only available to buy one, get one free.'
      );
    }
    if (buyOneGetOneFree && (type !== 'fixed' || value !== 0 || maxDiscount !== null)) {
      throw new AppError(
        400,
        'INVALID_VALUE',
        'Buy one, get one free requires fixed type, zero value and no maximum discount.'
      );
    }
    if (type === 'percentage' && (value < 0 || value > 100)) {
      throw new AppError(400, 'INVALID_VALUE', 'Percentage promotions must be 0-100.');
    }
    if (type === 'fixed' && value < 0) {
      throw new AppError(400, 'INVALID_VALUE', 'Fixed discount cannot be negative.');
    }
  }
}
