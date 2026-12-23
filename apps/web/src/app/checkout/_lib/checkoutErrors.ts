/** The order's locale from the storefront language: Arabic only when the shopper is on Arabic. */
export function orderLocale(language: string): 'en' | 'ar' {
  return language === 'ar' ? 'ar' : 'en';
}

/**
 * Shopper-facing copy for order-creation failures that need their own message.
 * Pure (takes `t`) so it is unit tested without mounting CheckoutClient.
 */
export function subscriptionRequiredCopy(code: string, t: (en: string, ar: string) => string) {
  if (code !== 'SUBSCRIPTION_REQUIRED') return null;
  return t(
    'This store is not taking orders right now. Please try again later.',
    'المتجر مش بيستقبل طلبات دلوقتي. جرّب تاني بعدين.'
  );
}

/** From how many open orders the signed-in shopper is told early. The limit itself is the server's (per shop). */
export const OPEN_ORDERS_NOTICE_FROM = 2;

/** Orders that still wait for the shop or for the money: the ones the server counts towards its limit. */
export function countOpenOrders(
  orders: ReadonlyArray<{ status: string; paymentStatus: string }> | null | undefined
): number {
  return (orders ?? []).filter(
    o =>
      (o.status === 'pending' || o.status === 'awaiting_payment_confirmation') &&
      (o.paymentStatus === 'unpaid' || o.paymentStatus === 'failed')
  ).length;
}

/**
 * `TOO_MANY_OPEN_HOLDS`. One code covers two cases the page cannot tell apart (this shopper's own open orders, or many
 * orders from a shared network), so the sentence is true for both and the way forward is the shop.
 */
export function tooManyOpenOrdersCopy(code: string, t: (en: string, ar: string) => string) {
  if (code !== 'TOO_MANY_OPEN_HOLDS') return null;
  return t(
    'This order was not placed. The shop cannot take another unpaid order right now, because earlier ones are still open. Contact the shop to confirm them, or cancel one you no longer need, then try again.',
    'الطلب ده متسجلش. المتجر مش هيقدر ياخد طلب جديد من غير دفع دلوقتي، عشان فيه طلبات قبله لسه مفتوحة. كلّم المتجر يأكدها، أو الغي طلب مش محتاجه، وجرّب تاني.'
  );
}

/** The page never learned what became of these: the order may exist. Any other code is an answer, and no order came of it. */
export function orderOutcomeUnknown(code: string | undefined): boolean {
  return (
    code === 'TIMEOUT' ||
    code === 'NETWORK_ERROR' ||
    code === 'INVALID_RESPONSE' ||
    code === 'UNKNOWN' ||
    code === 'INTERNAL_ERROR'
  );
}

/** What the shopper can do about `IDEMPOTENCY_CONFLICT`: this checkout already made an order, and now asks for something else. */
export interface CheckoutConflict {
  message: string;
  /** the same, for a page that cannot offer the button (the shopper signed in or out since); only set next to `canFinish` */
  messageWithoutFinish?: string;
  /** the first order took the cart: only that order can go on, so the page keeps its key */
  cartClaimed: boolean;
  /** the first details are still known here, so the first order can be finished as it is */
  canFinish: boolean;
}

/** Null for an answer without a reason (an older API): the caller then keeps its general sentence. */
export function checkoutConflict(
  details: unknown,
  firstDetailsKnown: boolean,
  t: (en: string, ar: string) => string
): CheckoutConflict | null {
  const d = (details ?? {}) as { reason?: string; orderNumber?: string; cartClaimed?: boolean };
  const cartClaimed = d.cartClaimed === true;
  if (d.reason === 'other-customer') {
    return {
      message: t(
        'An order was already placed from this checkout before you signed in or out, so no new order was placed. Contact the shop to check it.',
        'فيه طلب اتسجل من الصفحة دي قبل ما تسجّل دخول أو خروج، فمتسجلش طلب جديد. كلّم المتجر يراجعه.'
      ),
      cartClaimed,
      canFinish: false,
    };
  }
  if (d.reason !== 'changed' || !d.orderNumber) return null;
  const n = d.orderNumber;
  if (!cartClaimed) {
    return {
      message: t(
        `You already placed order ${n} from this page. Place the order again only if you want a second, separate order.`,
        `إنت سجلت الطلب رقم ${n} من الصفحة دي قبل كده. أكّد الطلب تاني بس لو عايز طلب تاني منفصل.`
      ),
      cartClaimed,
      canFinish: false,
    };
  }
  const messageWithoutFinish = t(
    `Order ${n} was already placed with the details you sent first, so your changes were not applied. Contact the shop about the change.`,
    `طلبك رقم ${n} اتسجل قبل كده بالبيانات اللي بعتها الأول، والتعديل ده متطبقش. كلّم المتجر بخصوص التعديل.`
  );
  return {
    message: firstDetailsKnown
      ? t(
          `Order ${n} was already placed with the details you sent first, so your changes were not applied. Finish that order as it is, or contact the shop about the change.`,
          `طلبك رقم ${n} اتسجل قبل كده بالبيانات اللي بعتها الأول، والتعديل ده متطبقش. كمّل الطلب زي ما هو، أو كلّم المتجر بخصوص التعديل.`
        )
      : messageWithoutFinish,
    messageWithoutFinish,
    cartClaimed,
    canFinish: firstDetailsKnown,
  };
}

interface PersonalisationRefusal {
  name?: string;
  nameAr?: string | null;
  label?: string;
  labelAr?: string;
  /** a piece of a box: the box has no field for its text */
  inBox?: boolean;
}

/**
 * `PERSONALISATION_REQUIRED` at order creation: a cart line of a product whose
 * merchant requires a text (e.g. the name to embroider) has none, typically
 * because it was added before the field became required. The text can only be
 * typed on the product page, so the copy names the item and the field and the
 * alert links back to the cart. Arabic first; each product name falls back to
 * the other language, never blank; a label missing in the active language reads
 * as the platform default ("your personalisation" / "التخصيص").
 */
export function personalisationRequiredCopy(
  code: string,
  details: unknown,
  t: (en: string, ar: string) => string,
  language: string
): string | null {
  if (code !== 'PERSONALISATION_REQUIRED') return null;
  const ar = language === 'ar';
  const raw = (details as { products?: unknown } | null | undefined)?.products;
  const items = (Array.isArray(raw) ? raw : []) as PersonalisationRefusal[];
  const pick = (en?: string | null, arText?: string | null) =>
    (ar ? arText || en : en || arText) || '';
  const parts = items
    // The product NAME is content (falls back across languages); the field LABEL is a
    // control word inside a sentence, so it never borrows the other language (F4): an
    // empty active-language label reads "your personalisation" / "التخصيص".
    .map(p => ({
      label: (ar ? p.labelAr : p.label) || '',
      product: pick(p.name, p.nameAr),
      inBox: p.inBox === true,
    }))
    .filter(p => p.product);
  if (parts.length === 0) {
    return t(
      'An item in your cart needs your personalisation. Add it on the product page.',
      'في منتج في سلتك محتاج تخصيص. اكتبه من صفحة المنتج.'
    );
  }
  return parts
    .map(p =>
      p.inBox
        ? t(
            `The personalisation for ${p.product} cannot be added inside a bundle. Remove the bundle and order the item on its own.`,
            `التخصيص بتاع «${p.product}» مش بيتكتب جوه باقة. شيل الباقة واطلب المنتج ده لوحده.`
          )
        : t(
            `Add “${p.label || 'your personalisation'}” for ${p.product} on its product page.`,
            `اكتب ${p.label || 'التخصيص'} لـ ${p.product} من صفحة المنتج.`
          )
    )
    .join(' ');
}

/**
 * `VARIANT_REQUIRED` at order creation: a cart line of a product with sizes/options carries none
 * (written before the cart gate, FU46 M-6). The size is chosen on the product page, so the copy
 * names the item(s) and the alert links back to the cart. Product names fall back across
 * languages, never blank.
 */
export function variantRequiredCopy(
  code: string,
  details: unknown,
  t: (en: string, ar: string) => string,
  language: string
): string | null {
  if (code !== 'VARIANT_REQUIRED') return null;
  const ar = language === 'ar';
  const raw = (details as { products?: unknown } | null | undefined)?.products;
  const names = ((Array.isArray(raw) ? raw : []) as { name?: string; nameAr?: string | null }[])
    .map(p => (ar ? p.nameAr || p.name : p.name || p.nameAr) || '')
    .filter(Boolean);
  if (names.length === 0) {
    return t(
      'An item in your cart needs a size. Choose it on the product page.',
      'في منتج في سلتك محتاج تختار المقاس. اختاره من صفحة المنتج.'
    );
  }
  const list = names.join(ar ? '، ' : ', ');
  return t(
    `Please choose a size for ${list} on its product page.`,
    `اختار المقاس لـ ${list} من صفحة المنتج.`
  );
}
