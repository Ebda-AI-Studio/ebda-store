/**
 * Promotion resolver — DB-facing orchestration for the checkout discount
 * pipeline. Resolves the customer targeting context (group + first-order) and
 * picks the single best automatic promotion for a cart. The eligibility/
 * discount math itself lives in the pure `promotion-targeting` module; this
 * layer only queries Prisma and feeds it a fully-resolved context.
 */
import { storeDb } from '../lib/repo-factory';
import { promotionCartDiscount, type TargetingCtx } from '@ebda/shared';
import { loadBuyerGroup } from './price-resolver.service';
import { ANONYMOUS_BUYER, type BuyerIdentity } from '../lib/buyer-identity';

/**
 * Resolve the customer's targeting context: the customer GROUP and first-order status.
 *
 * GROUP (Ruling B2B-2c/2e): group membership gates money benefits (group-targeted promotions and coupons, and group prices),
 * so it is decided by a `BuyerIdentity` and nothing else: the signed-in customer SESSION (via the `customers.user_id` link)
 * or a merchant's explicit Customer pick. A typed shipping phone / email and the account's self-edited `User.phone` are NOT
 * identities for this purpose: before 2026-10-21 they were, and anyone who typed a VIP's phone received the VIP promotion.
 * Guests (anonymous) get no group benefits.
 *
 * FIRST ORDER is unchanged: a registered customer is decided by a `customerId`-keyed order count (not the mutable shipping
 * fields, or varying them would re-qualify `firstOrderOnly` promotions on every order); a guest by the typed identity. That
 * path can only ever REDUCE what a typed identity gets (a prior order for that phone/email), it does not grant a group.
 */
export async function resolveCustomerContext(
  storeId: string,
  id: { phone?: string | null; email?: string | null; customerId?: string | null },
  buyer: BuyerIdentity = ANONYMOUS_BUYER
): Promise<{ customerGroupId: string | null; isFirstOrder: boolean }> {
  const group = await loadBuyerGroup(storeId, buyer);
  // A paused group gives its members no coupons or offers, as it gives them no group price (GROUP-A-1222, question 169).
  const customerGroupId = group?.isActive ? group.id : null;
  const customerId = id.customerId ?? (buyer.kind === 'session' ? buyer.userId : null);

  if (customerId) {
    const priorCount = await (
      await storeDb(storeId)
    ).order.count({
      where: { storeId, customerId, deletedAt: null, status: { not: 'cancelled' } },
    });
    return { customerGroupId, isFirstOrder: priorCount === 0 };
  }

  // Guest checkout: no reliable identity beyond what was typed into the shipping form this order. Used ONLY for
  // first-order status, never for group membership.
  if (!id.phone && !id.email) return { customerGroupId, isFirstOrder: true };
  const priorCount = await (
    await storeDb(storeId)
  ).order.count({
    where: {
      storeId,
      deletedAt: null,
      status: { not: 'cancelled' },
      OR: [
        ...(id.phone ? [{ shippingAddress: { path: ['phone'], equals: id.phone } }] : []),
        ...(id.email ? [{ shippingAddress: { path: ['email'], equals: id.email } }] : []),
      ],
    },
  });
  return { customerGroupId, isFirstOrder: priorCount === 0 };
}

/** Who is asking, for per-customer redemption caps. The same identity the coupon per-customer limit counts by. */
interface PromotionLimitsIdentity {
  customerId?: string | null;
  phone?: string | null;
  email?: string | null;
}

interface CappedPromotion {
  id: string;
  maxRedemptionsTotal: number | null;
  maxRedemptionsPerCustomer: number | null;
}

/**
 * How many LIVE orders already applied each capped promotion: the total, and how many of them were this buyer's.
 *
 * `mine` is null when the buyer cannot be identified at all (a guest with no phone and no email). A per-customer cap
 * cannot be counted for them, so `overCap` fails CLOSED for that buyer: the capped offer simply does not apply and the
 * order still checks out, which is the difference from a coupon (there the buyer asked for the code and is refused with
 * COUPON_NEEDS_CONTACT; here the offer applies itself, so a silent skip is the only behaviour that cannot leak the cap).
 * Cancelled, refunded and soft-deleted orders do not count, the same rule the coupon limit uses.
 */
async function countPromotionRedemptions(
  storeId: string,
  promos: CappedPromotion[],
  who?: PromotionLimitsIdentity
): Promise<{ total: Map<string, number>; mine: Map<string, number> | null }> {
  const total = new Map<string, number>();
  if (promos.length === 0) return { total, mine: new Map() };
  const db = await storeDb(storeId);
  const ids = promos.map(p => p.id);

  // Contextually typed at the call site, so `status.notIn` narrows to the enum rather than widening to string[].
  const rows = await db.order.groupBy({
    by: ['appliedPromotionId'],
    where: {
      storeId,
      appliedPromotionId: { in: ids },
      deletedAt: null,
      status: { notIn: ['cancelled', 'refunded'] },
    },
    _count: true,
  });
  for (const row of rows) if (row.appliedPromotionId) total.set(row.appliedPromotionId, row._count);

  if (!promos.some(p => p.maxRedemptionsPerCustomer != null)) return { total, mine: new Map() };

  const customerId = who?.customerId || null;
  const phone = who?.phone?.trim() || null;
  const email = who?.email?.trim().toLowerCase() || null;
  if (!customerId && !phone && !email) return { total, mine: null };

  const mine = new Map<string, number>();
  const mineRows = await db.order.groupBy({
    by: ['appliedPromotionId'],
    where: {
      storeId,
      appliedPromotionId: { in: ids },
      deletedAt: null,
      status: { notIn: ['cancelled', 'refunded'] },
      ...(customerId
        ? { customerId }
        : {
            OR: [
              ...(phone ? [{ shippingAddress: { path: ['phone'], equals: phone } }] : []),
              ...(email ? [{ shippingAddress: { path: ['email'], equals: email } }] : []),
            ],
          }),
    },
    _count: true,
  });
  for (const row of mineRows)
    if (row.appliedPromotionId) mine.set(row.appliedPromotionId, row._count);
  return { total, mine };
}

/** True when this buyer may no longer redeem the offer. NULL caps mean unlimited. */
function overCap(
  p: CappedPromotion,
  usage: { total: Map<string, number>; mine: Map<string, number> | null }
): boolean {
  if (p.maxRedemptionsTotal !== null && (usage.total.get(p.id) ?? 0) >= p.maxRedemptionsTotal)
    return true;
  if (p.maxRedemptionsPerCustomer !== null) {
    if (usage.mine === null) return true; // unidentifiable buyer: never hand out a per-customer-capped offer
    if ((usage.mine.get(p.id) ?? 0) >= p.maxRedemptionsPerCustomer) return true;
  }
  return false;
}

/** The offer the storefront should show, with the merchant's own name for it. */
export interface BestPromotion {
  promotionId: string;
  discount: number;
  /** Units the offer gave away, index-aligned with `ctx.cartItems` (buy-one-get-one only; empty otherwise). */
  freeQuantities: number[];
  name: string;
  nameAr: string | null;
  buyOneGetOneFree: boolean;
}

/** Every automatic promotion that is live right now for this store: ONE query, shared by the cart resolver and the
 *  listing page's card offers. Free shipping acts on the shipping line and is resolved elsewhere. */
export async function loadActivePromotions(storeId: string) {
  const now = new Date();
  return (await storeDb(storeId)).promotion.findMany({
    where: {
      storeId,
      isActive: true,
      type: { not: 'free_shipping' },
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
      ],
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
  });
}

export type ActivePromotionRow = Awaited<ReturnType<typeof loadActivePromotions>>[number];

/**
 * How much of each capped promotion this buyer has already used: the total across live orders, and this buyer's own
 * count (null when the buyer cannot be identified at all). Computed ONCE per query for every capped offer, so a page
 * of cards and a cart both pay a single pair of counts.
 */
export async function loadPromotionUsage(
  storeId: string,
  promos: readonly ActivePromotionRow[],
  who?: PromotionLimitsIdentity
) {
  const capped = promos.filter(
    p => p.maxRedemptionsTotal != null || p.maxRedemptionsPerCustomer != null
  );
  return countPromotionRedemptions(storeId, capped, who);
}

/**
 * The single best automatic promotion for a cart, from rows already loaded (pure: no DB). The listing page's card
 * offers call this once per product against ONE shared query, so a grid of forty products is not forty queries.
 *
 * `usage` carries the redemption counts; when it is absent the caller has decided caps do not apply here.
 */
export function pickBestPromotion(
  promos: readonly ActivePromotionRow[],
  ctx: TargetingCtx,
  usage?: Awaited<ReturnType<typeof countPromotionRedemptions>>
): BestPromotion | null {
  let best: BestPromotion | null = null;
  // A pairing offer that is eligible but has not freed anything YET (one unit of a buy-one-get-one) is kept aside:
  // the storefront names the offer before the shopper reaches the quantity that triggers it, and a zero discount
  // costs nothing anywhere (checkout only records an applied promotion when the discount is above zero).
  let pending: BestPromotion | null = null;
  for (const p of promos) {
    // Redemption caps: an offer that has used up its total (or this buyer's) allowance is not a candidate, so the next
    // best eligible offer applies instead of the cart silently losing its discount.
    if (usage && overCap(p, usage)) continue;
    const r = promotionCartDiscount(p, ctx);
    if (!r.eligible) continue;
    const discount = r.discount;
    if (discount <= 0) {
      if (!pending && p.buyOneGetOneFree)
        pending = {
          promotionId: p.id,
          discount: 0,
          freeQuantities: r.freeQuantities ?? [],
          name: p.name,
          nameAr: p.nameAr ?? null,
          buyOneGetOneFree: true,
        };
      continue;
    }
    // priority already ordered desc; first eligible with max discount stands.
    if (!best || discount > best.discount)
      best = {
        promotionId: p.id,
        discount,
        freeQuantities: r.freeQuantities ?? [],
        name: p.name,
        nameAr: p.nameAr ?? null,
        buyOneGetOneFree: p.buyOneGetOneFree === true,
      };
  }
  return best ?? pending;
}

export async function resolveBestPromotion(
  storeId: string,
  ctx: TargetingCtx,
  who?: PromotionLimitsIdentity
): Promise<BestPromotion | null> {
  const promos = await loadActivePromotions(storeId);
  return pickBestPromotion(promos, ctx, await loadPromotionUsage(storeId, promos, who));
}
