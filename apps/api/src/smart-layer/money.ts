/**
 * ONE place that turns an amount into words for the assistant's model. Amounts are stored as integer piastres (minor units); a model that is
 * handed `3964000` says "3,964,000 EGP" (live 2026-12-07: 4,192,000 EGP where the admin showed 39,640). So no tool hands the model a raw
 * amount: it gets "39,640 EGP", already converted, with the store's currency, and never converts anything itself.
 *  - `moneyText(minor, currency)`: the one formatter (`1234567` -> "12,345.67 EGP", `3964000` -> "39,640 EGP").
 *  - `formatMoneyFields(value, currency)`: walks a tool result and replaces the number under a KNOWN money key with `moneyText`.
 *  - `withMoneyText(value, currency)`: for OUTSIDE assistants (MCP): keeps the number, writes `<key>_text` ("100.00 EGP") right before it.
 *  - `promptData(value, currency)`: the only way business data goes into a prompt as JSON; amounts as text, an unknown amount left out.
 *  - `findRawMoney(value)`: the guard's eye: the paths of numbers that sit under a money-looking key (tests fail on any hit).
 */
import { REGION, minorToDecimalString } from '@ebda/shared';

/** `1234567` -> "12,345.67 EGP"; a whole amount drops ".00". `null` stays null. Money is integer minor units. */
export function moneyText(
  minor: number | null | undefined,
  currency?: string | null
): string | null {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return null;
  const cur = currency || REGION.currency;
  const dec = minorToDecimalString(minor, cur);
  const [whole = '0', frac] = dec.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const grouped = whole.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const tail = frac && /[1-9]/.test(frac) ? `.${frac}` : '';
  return `${sign}${grouped}${tail} ${cur}`;
}

/**
 * Keys that hold an amount in MINOR units in the merchant read model (Merchant MCP reads, billing charges). A number under one of these is
 * converted; anything else is left alone, so a count is never turned into money.
 */
const MONEY_KEYS: ReadonlySet<string> = new Set([
  'price',
  'compareAtPrice',
  'costPrice',
  'subtotal',
  'tax',
  'shipping',
  'shippingFee',
  'discount',
  'couponDiscount',
  'promotionDiscount',
  'bundleDiscount',
  'loyaltyDiscount',
  'walletAmount',
  'extraAmount',
  'amount',
  'total',
  'totalRevenue',
  'previousRevenue',
  'averageOrderValue',
  'avgOrderValue',
  'totalProfit',
  'previousProfit',
  'profitRevenueMissingCost',
  'revenue',
  'revenueFils',
  'totalSpent',
  'totalRefunded',
  'amountMinor',
  'vatMinor',
  'refundedAmount',
  'unitPrice',
  'previousUnitPrice',
  'minOrderAmount',
  'maxDiscount',
  'stockValue',
]);

/** Subtrees whose numbers are never money (paging counts: `pagination.total` is a number of rows). */
const SKIP = new Set(['pagination']);

export function formatMoneyFields<T>(value: T, currency?: string | null): T {
  const walk = (v: unknown, key: string | null): unknown => {
    if (Array.isArray(v)) return v.map(x => walk(x, key));
    if (v && typeof v === 'object') {
      if (v instanceof Date) return v;
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [
          k,
          SKIP.has(k) ? x : walk(x, k),
        ])
      );
    }
    if (typeof v === 'number' && key !== null && MONEY_KEYS.has(key)) return moneyText(v, currency);
    return v;
  };
  return walk(value, null) as T;
}

/** `10000` -> "100.00 EGP": always with its decimals, for a reader that also sees the raw number next to it. */
export function exactMoneyText(minor: number, currency?: string | null): string {
  const cur = currency || REGION.currency;
  return `${minorToDecimalString(minor, cur)} ${cur}`;
}

/** A coupon's `value` is a percent or an amount, depending on its type: "10%", "50.00 EGP off", "free shipping". */
export function couponValueText(c: { type: string; value: number }, currency?: string | null) {
  if (c.type === 'percentage') return `${c.value}%`;
  return c.type === 'fixed' ? `${exactMoneyText(c.value, currency)} off` : 'free shipping';
}

/** Keeps every field and adds `<key>_text` before each amount: an outside assistant that already reads the number keeps working. */
export function withMoneyText<T>(value: T, currency?: string | null): T {
  if (Array.isArray(value)) return value.map(x => withMoneyText(x, currency)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([k, x]) => {
      if (SKIP.has(k)) return [[k, x]];
      if (typeof x === 'number' && MONEY_KEYS.has(k))
        return [
          [`${k}_text`, exactMoneyText(x, currency)],
          [k, x],
        ];
      return [[k, withMoneyText(x, currency)]];
    })
  ) as T;
}

/**
 * Business data as JSON for a model prompt. Known amounts become text with their unit; a number under a money-looking key this file does
 * not know is left out, because a figure the model never sees cannot be quoted 100 times too high.
 */
export function promptData(value: unknown, currency?: string | null): string {
  return JSON.stringify(formatMoneyFields(value, currency), (k, v: unknown) =>
    typeof v === 'number' && isMoneyLike(k) ? undefined : v
  );
}

/** A key that looks like it holds an amount. Used by the guard and to leave a figure out of a prompt (never to convert). */
const MONEY_LIKE =
  /(price|total|amount|revenue|spent|cost|fee|shipping|discount|tax|vat|profit|refund|balance|subtotal|minor|fils|aov|value)/i;
/** Number-valued keys that look like money but are counts, shares or day counts. Each one is a decision: a new one needs a reason here. */
const NOT_MONEY: ReadonlySet<string> = new Set([
  'totalOrders', // a count
  'totalCustomers',
  'allTimeCustomers',
  'totalProducts',
  'totalPages',
  'refundedCount', // a count
  'profitItemsMissingCost', // a count of lines
  'revenueChange', // a percent
  'profitChange', // a percent
  'taxIncludedInPrice', // a boolean
]);

const isMoneyLike = (key: string): boolean => MONEY_LIKE.test(key) && !NOT_MONEY.has(key);

/** Paths of numbers that sit under a money-looking key and have no `<key>_text` next to them. `[]` means the result carries no raw amount. */
// pq-allow(unused-export): the guard's eye, imported by tests/unit/assistant-money-and-periods.test.ts
export function findRawMoney(value: unknown, path = '$', key: string | null = null): string[] {
  if (Array.isArray(value)) return value.flatMap((x, i) => findRawMoney(x, `${path}[${i}]`, key));
  if (value && typeof value === 'object') {
    if (value instanceof Date) return [];
    const row = value as Record<string, unknown>;
    return Object.entries(row).flatMap(([k, x]) =>
      SKIP.has(k) || (typeof x === 'number' && typeof row[`${k}_text`] === 'string')
        ? []
        : findRawMoney(x, `${path}.${k}`, k)
    );
  }
  return typeof value === 'number' && key !== null && isMoneyLike(key) ? [path] : [];
}

// ---- what the merchant TYPES: pounds ----------------------------------------------------------------------------------------------------------
/**
 * Merchants type pounds ("650", "650.50", Arabic-Indic digits, "650 جنيه"). ONE place reads that text and ONE place turns pounds into integer piasters:
 *  - `parsePounds(x)` -> a number of pounds with at most two decimals, or null when it is not an amount. IDEMPOTENT (pounds in, the same pounds out),
 *    so a schema may use it: an undo re-parses the stored arguments through the same schema and must never convert twice.
 *  - `poundsToPiasters(p)` -> integer piasters. Called once, where a tool builds a preview row or calls a service, never inside a schema.
 */
// Arabic-Indic (U+0660..) and Persian (U+06F0..) digits, written as code points: the repo bans the literal digits outside this kind of normaliser
const ARABIC_ZERO = 0x0660;
const PERSIAN_ZERO = 0x06f0;
const CURRENCY_WORDS =
  /(جنيها|جنيهات|جنيه|جنية|ج\.?\s?م\.?|egp|l\.?\s?e\.?|pounds?|ج)\s*$|^\s*(egp|l\.?\s?e\.?)/gi;

export function parsePounds(v: unknown): number | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? Math.round(v * 100) / 100 : null;
  }
  if (typeof v !== 'string') return null;
  let s = v
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - ARABIC_ZERO))
    .replace(/[\u06f0-\u06f9]/g, d => String(d.charCodeAt(0) - PERSIAN_ZERO))
    .replace(/\u066b/g, '.')
    .replace(/[\u066c\u00a0\s]/g, m => (m === '\u066c' ? ',' : ' '))
    .trim();
  s = s.replace(CURRENCY_WORDS, '').trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

/** Pounds (at most two decimals) -> integer piasters. The ONE conversion of a typed amount. */
export const poundsToPiasters = (pounds: number): number => Math.round(pounds * 100);
