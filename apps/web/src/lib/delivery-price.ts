/**
 * The words for the server's delivery answer (GET /stores/public/:id/shipping/summary). No figure is computed here: the API runs
 * the checkout's own resolver, this file only says what it answered. Amounts are integer piasters.
 */
interface Figures {
  minFee: number;
  maxFee: number;
  freeOver: { amount: number; missing: number } | null;
}

export interface DeliverySummary extends Figures {
  state: 'unset' | 'unavailable' | 'free' | 'one' | 'range';
  everywhere: boolean;
  /** state `free` for all places only: the order reached its free-over amount (absent = not known to). */
  freeByAmount?: boolean;
  governorate: { en: string; ar: string } | null;
  /** For a cart: the VAT the order charges now. */
  vat?: { ratePercent: number; includedInPrice: boolean };
  /** Prices without VAT: what delivery adds to the order total, its VAT included. */
  withVat?: { min: number; max: number };
  governorates?: Array<{ en: string; ar: string; allAreas: boolean } & Figures>;
}

type Lang = 'ar' | 'en';
type Format = (amount: number, opts?: { fixedDecimals?: boolean }) => string;

/** "EGP 50", "EGP 50 to EGP 90", "up to EGP 90" (some places are free), "Free". */
export function feeText(f: Figures, lang: Lang, fmt: Format): string {
  if (f.maxFee === 0) return lang === 'ar' ? 'مجاني' : 'Free';
  if (f.minFee === f.maxFee) return fmt(f.maxFee);
  if (f.minFee === 0) return lang === 'ar' ? `لحد ${fmt(f.maxFee)}` : `up to ${fmt(f.maxFee)}`;
  // Both ends in one style: "50.00 to 120.50", not "50 to 120.50".
  const opts = { fixedDecimals: f.minFee % 100 !== 0 || f.maxFee % 100 !== 0 };
  const [min, max] = [fmt(f.minFee, opts), fmt(f.maxFee, opts)];
  return lang === 'ar' ? `من ${min} إلى ${max}` : `${min} to ${max}`;
}

export function freeOverText(f: Figures, lang: Lang, fmt: Format): string | null {
  if (!f.freeOver) return null;
  const amount = fmt(f.freeOver.amount);
  return lang === 'ar' ? `مجاني للطلبات من ${amount}` : `Free on orders of ${amount} or more`;
}

/** The line under the buy button. */
export function productDeliveryText(s: DeliverySummary, lang: Lang, fmt: Format): string {
  const ar = lang === 'ar';
  if (s.state === 'unset')
    return ar ? 'سعر التوصيل بيتحدد مع المتجر' : 'The delivery price is set by the store';
  if (s.state === 'unavailable')
    return ar ? 'المتجر مش بيوصّل لمنطقتك' : 'The store does not deliver to your area';
  const place = s.governorate?.[lang];
  if (s.state === 'free') {
    if (place) return ar ? `التوصيل في ${place}: مجاني` : `Delivery to ${place}: free`;
    if (s.everywhere) return ar ? 'التوصيل مجاني' : 'Free delivery';
    return ar
      ? 'التوصيل مجاني للمناطق اللي المتجر بيوصّلها'
      : 'Free delivery to the areas this store serves';
  }
  const fee = feeText(s, lang, fmt);
  const label = place ? (ar ? `التوصيل في ${place}:` : `Delivery to ${place}:`) : null;
  const price = `${label ?? (ar ? 'التوصيل' : 'Delivery')} ${fee}`;
  const free = freeOverText(s, lang, fmt);
  return free ? `${price}${ar ? '، ' : '. '}${ar ? `و${free}` : free}` : price;
}

/**
 * "Free" in the cart is shown only when the server's answer is for the shopper's own place, or when it is free
 * everywhere BECAUSE the order reached its free-over amount. Free for an unknown place with no such amount is
 * not said: the delivery row keeps "Calculated at checkout" until the area is known.
 */
export function cartDeliveryIsFree(s: DeliverySummary | null): boolean {
  return s?.state === 'free' && (s.governorate !== null || s.freeByAmount === true);
}

/** The delivery row of the cart. null = not known: the summary keeps "Calculated at checkout". */
export function cartDeliveryText(
  s: DeliverySummary | null,
  lang: Lang,
  fmt: Format
): string | null {
  if (!s) return null;
  if (s.state === 'free' && !cartDeliveryIsFree(s)) return null;
  if (s.state === 'unset') return lang === 'ar' ? 'بيتحدد مع المتجر' : 'Set by the store';
  if (s.state === 'unavailable')
    return lang === 'ar' ? 'المتجر مش بيوصّل لمنطقتك' : 'Not delivered to your area';
  // The total below already holds the VAT of the goods: this row brings its own VAT, so the two add up to the order.
  if (s.withVat) {
    const { min, max } = s.withVat;
    const fee = feeText({ minFee: min, maxFee: max, freeOver: null }, lang, fmt);
    return lang === 'ar' ? `${fee} شامل الضريبة` : `${fee} incl. VAT`;
  }
  return feeText(s, lang, fmt);
}

export function missingForFreeText(
  s: DeliverySummary | null,
  lang: Lang,
  fmt: Format
): string | null {
  if (!s?.freeOver || s.freeOver.missing <= 0) return null;
  const missing = fmt(s.freeOver.missing);
  return lang === 'ar'
    ? `ضيف بـ ${missing} كمان والتوصيل يبقى مجاني.`
    : `Add ${missing} more and delivery is free.`;
}

/**
 * The delivery fee the cart can ADD to its total: only when the server answered ONE fee (what delivery adds to the order, its VAT
 * included when the shop adds VAT on top). A range, a free-for-some answer or no answer is not added: the total then stays named
 * "before delivery" and the delivery row says what is known. First live Bosta order (2026-12-14): "Total before delivery EGP 500"
 * sat right under "Shipping EGP 100" for a place whose fee was already known.
 */
export function cartAddableDeliveryFee(s: DeliverySummary | null): number | null {
  if (!s || s.state !== 'one') return null;
  const lo = s.withVat?.min ?? s.minFee;
  const hi = s.withVat?.max ?? s.maxFee;
  return lo === hi && lo > 0 ? lo : null;
}
