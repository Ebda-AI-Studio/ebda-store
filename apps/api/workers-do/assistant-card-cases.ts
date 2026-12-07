/** The inputs of assistant-card-shows-every-value.test.ts: which record an id points at, values with a format, either/or fields, and the short list of fields a card may leave out. */
import { T0, idOf, wordOf, type Fixed } from './assistant-world';

// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const idTarget = { owner: idOf('users', 1) };

/** id field -> [table, name columns that count as "named" (all must be on the card)]. */
const IDS: Record<string, [string, string[]]> = {
  productId: ['products', ['name']],
  variantId: ['product_variants', ['title']],
  categoryId: ['categories', ['name']],
  faqId: ['store_faqs', ['question']],
  couponId: ['coupons', ['code']],
  bundleId: ['bundles', ['name']],
  chartId: ['size_charts', ['name']],
  postId: ['blog_posts', ['title']],
  orderId: ['orders', ['order_number']],
  returnId: ['return_requests', ['return_number']],
  rateId: ['shipping_area_rates', ['area']],
  customerId: ['customers', ['first_name']],
  groupId: ['customer_groups', ['name']],
  reviewId: ['reviews', ['title']],
  expenseAccountId: ['accounts', ['name_en']],
  paidFromAccountId: ['accounts', ['name_en']],
  parentId: ['accounts', ['name_en']],
  supplierId: ['suppliers', ['name']],
  locationId: ['store_locations', ['name']],
  receiptId: ['instapay_receipts', []],
  backorderId: ['backorders', []],
  warehouseId: ['warehouses', ['name']],
  poId: ['purchase_orders', ['po_number']],
  poItemId: ['purchase_order_items', []],
  applicationId: ['wholesale_applications', ['business_name']],
  transactionId: ['bank_transactions', ['description']],
  journalEntryId: ['journal_entries', ['entry_number']],
  anomalyId: ['profit_anomalies', []],
  campaignId: ['campaigns', ['name']],
  affiliateId: ['affiliates', ['name']],
  promotionId: ['promotions', ['name']],
};

/**
 * The records that do not live in the store or the platform database of this lane (accounts, the platform's own store row, plans, staff), as a Prisma-shaped reader.
 * An account answers for any id, under the same words as the CRM customer with the same row number.
 */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export function outsideRecords(storeId: string): unknown {
  const base = { createdAt: new Date(T0), updatedAt: new Date(T0), deletedAt: null };
  const user = (id: string) => {
    const i = Number(id.slice(-1)) || 1;
    return {
      ...base,
      id,
      role: 'customer',
      status: 'active',
      isActive: true,
      email: `c${i}@example.test`,
      phone: `+20101100000${i}`,
      firstName: wordOf('customers', 'first_name', i),
      lastName: wordOf('customers', 'last_name', i),
    };
  };
  const plan = (code: string, i: number) => ({
    ...base,
    id: idOf('plans', i),
    code,
    name: wordOf('plans', 'name', i),
    nameAr: wordOf('plans', 'name', i),
    priceMonthly: 10000 * i,
    priceYearly: 100000 * i,
    isActive: true,
    limits: {},
    features: {},
  });
  const rows: Record<string, (ids: string[]) => Array<Record<string, unknown>>> = {
    store: () => [
      {
        ...base,
        id: storeId,
        name: 'Shop',
        slug: 's-11111111',
        status: 'active',
        settings: {},
        ownerId: idTarget.owner,
      },
    ],
    user: ids => (ids.length ? ids : [idOf('customers', 1)]).map(user),
    plan: () => [plan('starter', 1), plan('growth', 2)],
    storeStaff: () => [
      {
        ...base,
        id: idOf('store_staff', 1),
        storeId,
        userId: idOf('customers', 2),
        role: 'staff',
        user: user(idOf('customers', 2)),
      },
    ],
  };
  const idsIn = (w: unknown): string[] =>
    (JSON.stringify(w ?? {}).match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? []).filter(x => x !== storeId);
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, op) => async (q?: { where?: unknown }) => {
          const found = rows[name]?.(idsIn(q?.where)) ?? [];
          if (op === 'findMany') return found;
          if (op === 'count') return found.length;
          if (String(op).startsWith('find')) return found[0] ?? null;
          throw new Error(`a preview must not write: ${name}.${String(op)}`);
        },
      }
    );
  const client: unknown = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === 'then'
          ? undefined
          : k === '$transaction'
            ? (fn: (c: unknown) => unknown) => fn(client)
            : String(k).startsWith('$')
              ? async () => []
              : model(String(k)),
    }
  );
  return client;
}

/** Products 3-6: one name inside another, and two products with the same name. */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const TRICKY = { inside: [3, 4], equal: [5, 6] };
const TWINS: Record<number, string> = {
  3: 'Ring',
  4: 'Gold Ring',
  5: 'Twin',
  6: 'Twin',
  9: 'Price Twin',
  10: 'Price Twin',
  11: 'Same Twin',
  12: 'Same Twin',
  16: 'Option Twin',
  17: 'Option Twin',
};
/** The rows listed share a value, every other row has its own word. */
const shared =
  (table: string, column: string, values: Record<number, string | number>) => (i: unknown) =>
    values[i as number] ?? wordOf(table, column, i as number);
/**
 * Product names are LONG (over 48 bytes in both languages), because a store's Durable Object refuses a LIKE pattern over 50 bytes and every earlier seed name was short.
 * Row 2 has a name of 200 letters, row 7 has % _ and a quote in it. The twins above stay as they are (they are the point of their own pairs).
 */
const LONG = {
  ar: 'خاتم ذهب عيار 18 بفص زمرد أخضر',
  en: 'Gold ring size 18 with a green emerald stone',
};
// pq-allow(unused-export): imported by assistant-long-names.test.ts
export const longProductName = (lang: 'ar' | 'en', i: number): string => {
  const w = wordOf('products', lang === 'ar' ? 'name_ar' : 'name', i);
  if (i === 2) return `${(lang === 'ar' ? 'خاتم ' : 'Ring ').repeat(40)}${w}`;
  if (i === 7) return `${LONG[lang]} 50% off_ring O'Neil ${w}`;
  return `${LONG[lang]} ${w}`;
};
const longNames =
  (lang: 'ar' | 'en', twins: Record<number, string>) =>
  (i: unknown): string =>
    twins[i as number] ?? longProductName(lang, i as number);
const SHIRTS = { 3: 'Shirts', 4: 'Shirts', 5: 'Socks', 6: 'Socks' };
const BRANCHES = { 3: 'Main', 4: 'Main', 5: 'Kiosk', 6: 'Kiosk' };
const OFFERS = { 3: 'Sale', 4: 'Sale', 5: 'Eid', 6: 'Eid' };
const PRICES: Record<number, number> = { 5: 9000, 6: 9000, 9: 9100, 10: 9200, 11: 9300, 12: 9300 };
/** Columns of the seeded world that need a real status, amount or shape. */
export const FIXED: Fixed = {
  products: {
    name: longNames('en', TWINS),
    name_ar: longNames('ar', { ...TWINS, 14: 'خاتم توأم', 15: 'خاتم توأم' }),
    price: i => PRICES[i as number] ?? 7000 + (i as number),
    sku: i => (i >= 9 && i <= 12 ? null : wordOf('products', 'sku', i as number)),
    inventory: 500,
    status: 'active',
  },
  product_variants: {
    // 1 and 2 belong to products 1 and 2; product 13 has two options L and two options M; the two "Option Twin" products have one option S each
    product_id: i => idOf('products', [1, 2, 13, 13, 13, 13, 16, 17][(i as number) - 1]),
    title: shared('product_variants', 'title', { 3: 'L', 4: 'L', 5: 'M', 6: 'M', 7: 'S', 8: 'S' }),
    sku: i => (i >= 5 ? null : wordOf('product_variants', 'sku', i as number)),
    price: i => (i <= 2 ? null : 8100),
  },
  categories: {
    is_active: 1,
    name: shared('categories', 'name', SHIRTS),
    name_ar: shared('categories', 'name_ar', SHIRTS),
    parent_id: i => (i === 3 || i === 4 ? idOf('categories', i - 2) : null),
  },
  store_locations: {
    name: shared('store_locations', 'name', BRANCHES),
    name_ar: shared('store_locations', 'name_ar', BRANCHES),
    address: shared('store_locations', 'address', { 5: '1 Nile St', 6: '1 Nile St' }),
    country: 'Egypt',
  },
  coupons: { name: 'One coupon name', name_ar: 'One coupon name' },
  promotions: {
    name: shared('promotions', 'name', OFFERS),
    name_ar: shared('promotions', 'name_ar', OFFERS),
    type: 'percentage',
    value: i => (i === 3 ? 10 : i === 4 ? 20 : 30),
  },
  shipping_area_rates: {
    governorate: shared('shipping_area_rates', 'governorate', {}),
    governorate_ar: shared('shipping_area_rates', 'governorate_ar', { 5: 'محافظة', 6: 'محافظة' }),
    area: shared('shipping_area_rates', 'area', { 3: 'Center', 4: 'Center' }),
    area_ar: shared('shipping_area_rates', 'area_ar', { 3: 'وسط', 4: 'وسط', 5: 'حي', 6: 'حي' }),
    delivery_fee: 5000,
  },
};

/**
 * Two DIFFERENT targets: their cards must differ in words a merchant can read. `same` = nothing readable differs, so both cards must be refused and the refusal names
 * the screen. Each side says which seeded row the id fields point at.
 */
type Pair = { what: string; a: Record<string, number>; b: Record<string, number>; same?: true };
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const PAIRS: Pair[] = [
  { what: 'products, other code', a: { productId: 5 }, b: { productId: 6 } },
  { what: 'products, other price', a: { productId: 9 }, b: { productId: 10 } },
  { what: 'products, one Arabic name', a: { productId: 14 }, b: { productId: 15 } },
  { what: 'products, nothing differs', a: { productId: 11 }, b: { productId: 12 }, same: true },
  {
    what: 'options, other code',
    a: { productId: 13, variantId: 3 },
    b: { productId: 13, variantId: 4 },
  },
  {
    what: 'options, nothing differs',
    a: { productId: 13, variantId: 5 },
    b: { productId: 13, variantId: 6 },
    same: true,
  },
  {
    what: 'one option name on two products with one name',
    a: { productId: 16, variantId: 7 },
    b: { productId: 17, variantId: 8 },
  },
  { what: 'categories, other parent', a: { categoryId: 3 }, b: { categoryId: 4 } },
  { what: 'categories, nothing differs', a: { categoryId: 5 }, b: { categoryId: 6 }, same: true },
  { what: 'branches, other name', a: { locationId: 1 }, b: { locationId: 2 } },
  { what: 'branches, other address', a: { locationId: 3 }, b: { locationId: 4 } },
  { what: 'branches, nothing differs', a: { locationId: 5 }, b: { locationId: 6 }, same: true },
  { what: 'coupons, one name', a: { couponId: 1 }, b: { couponId: 2 } },
  { what: 'offers, other discount', a: { promotionId: 3 }, b: { promotionId: 4 } },
  { what: 'offers, nothing differs', a: { promotionId: 5 }, b: { promotionId: 6 }, same: true },
  { what: 'areas, one name in two governorates', a: { rateId: 3 }, b: { rateId: 4 } },
  { what: 'areas, one Arabic name', a: { rateId: 5 }, b: { rateId: 6 } },
];
/** `crossSellProductIds` -> `productId`. */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const idFieldOf = (key: string): string =>
  key.replace(/Ids$/, 'Id').replace(/^(crossSell|upsell|scope)ProductId$/, 'productId');
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const tableOf = (idField: string): string => IDS[idField]![0];

/** Fields that mean nothing alone: the card of ONE field is made with these beside it (`*` = always, `-x` = not x). Every other field must give a card on its own. */
const BESIDE: Record<string, Record<string, string[]>> = {
  coupon_update: { type: ['value'] },
  inventory_adjust: { '*': ['delta'], setTo: ['-delta'] },
  inventory_set_threshold: {
    '*': ['productIds', 'threshold'],
    changes: ['-productIds', '-threshold'],
  },
  product_create: { '*': ['name'], nameAr: ['-name'] },
  product_set_categories: {
    '*': ['productIds', 'categoryIds'],
    changes: ['-productIds', '-categoryIds'],
  },
  product_set_tags: { '*': ['productIds', 'tags'], changes: ['-productIds', '-tags'] },
  product_update_fields: { savedDiscount: ['price'], compareAtPrice: ['price'] },
  products_bulk_update: {
    '*': ['productIds'],
    productIds: ['status'],
    categoryName: ['-productIds', 'status'],
    exact: ['-productIds', 'exact[].price'],
    ...Object.fromEntries(
      ['price', 'status', 'isFeatured', 'isNew', 'isBestSeller'].map(k => [
        `exact[].${k}`,
        ['-productIds', 'exact'],
      ])
    ),
  },
};
/** The optional fields on the card of `field` alone. */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export function fieldsWith(tool: string, field: string): Set<string> {
  const own = BESIDE[tool]?.[field] ?? [];
  const out = new Set([field, ...(BESIDE[tool]?.['*'] ?? []), ...own.filter(x => x[0] !== '-')]);
  for (const x of own) if (x[0] === '-') out.delete(x.slice(1));
  return out;
}

/** `tool.field` -> why the card may leave it out. An entry the card does show fails the test. */
export const ALLOWED: Record<string, string> = {
  'whatsapp_consent_revoke.phone':
    "a shopper's number the merchant typed: the card shows it masked on purpose",
};

/** `rows`: which seeded record (row number) an id field points at, when the first one is not in the right state. */
type Scenario = { skip?: string[]; over?: Record<string, unknown>; rows?: Record<string, number> };
/** Tools whose fields exclude each other: each scenario leaves some out, together they fill every field. */
const SOON = new Date(Date.now() + 5 * 86_400_000).toISOString();
const BULK = ['productIds', 'categoryName', 'pricePercent', 'status', 'isFeatured'];
const SCENARIOS: Record<string, Scenario[]> = {
  account_add: [{ over: { code: '5123' } }],
  barcode_count_set: [{}],
  campaign_send: [{ over: { scheduledAt: SOON } }],
  campaign_send_draft: [{ over: { scheduledAt: SOON } }],
  checkout_delivery_set: [
    { over: { 'deliveryDays.min': 3, 'deliveryDays.max': 8, 'deliveryOffDays[]': 5 } },
  ],
  instalments_settings: [
    { skip: ['remove'] },
    {
      skip: ['enabled', 'months', 'markupPct', 'minPriceEgp', 'providerAr', 'providerEn'],
      over: { remove: true },
    },
  ],
  inventory_adjust: [
    { skip: ['setTo'], rows: { productId: 7 } },
    { skip: ['delta'], rows: { productId: 7 } },
  ],
  inventory_set_threshold: [{ skip: ['changes'] }, { skip: ['productIds', 'threshold'] }],
  notification_settings: [
    {
      over: {
        events: [
          { event: 'order_confirmed', sms: true, push: false },
          { event: 'order_shipped', sms: false, push: true },
        ],
      },
    },
  ],
  product_update_fields: [{ skip: ['savedDiscount'] }, { skip: ['compareAtPrice'] }],
  // product 1 is already in category 1: asking for others makes "add" and "set" different
  product_set_categories: [
    { skip: ['changes'], rows: { 'categoryIds[]': 2 } },
    { skip: ['productIds', 'categoryIds'], rows: { 'changes[].categoryIds[]': 2 } },
  ],
  product_set_tags: [{ skip: ['changes'] }, { skip: ['productIds', 'tags'] }],
  products_bulk_update: [
    { skip: ['exact', 'categoryName'], rows: { 'productIds[]': 7 } },
    { skip: ['exact', 'productIds'], over: { categoryName: wordOf('categories', 'name', 1) } },
    { skip: [...BULK, 'isNew', 'isBestSeller'], rows: { 'exact[].productId': 7 } },
  ],
  whatsapp_buttons_set: [{ over: { whatsappPhone: '+201012345678' } }],
  wholesale_decide: [{ skip: ['note'] }, { skip: ['groupId'], over: { decision: 'reject' } }],
};
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const scenariosOf = (tool: string): Scenario[] => SCENARIOS[tool] ?? [{}];

type Js = {
  type?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  description?: string;
};
const LINKS = /^(facebook|instagram|twitter|tiktok|youtube|snapchat|linkedin|wikidata|wikipedia)$/;
export function valueFor(
  _tool: string,
  path: string,
  s: Js,
  n: number,
  row: number
): { value: unknown; names?: string[][] } {
  const key = path
    .replace(/(\[\])+$/, '')
    .split('.')
    .pop()!;
  const tok = `zq${(n + 100).toString(36)}x${row}`;
  if (s.enum) return { value: s.enum[0] };
  if (s.type === 'boolean') return { value: true };
  if (s.type === 'integer' || s.type === 'number') {
    const v = 40 + n * 3 + row;
    const max = s.maximum ?? 1e9;
    const min = s.minimum ?? 0;
    if (v <= max) return { value: Math.max(v, min) };
    return { value: max - ((n + row) % Math.max(1, max - min)) };
  }
  const hit = IDS[idFieldOf(key)];
  if (hit)
    return {
      value: idOf(hit[0], row),
      // the Arabic card may say the Arabic name of the same record
      names: hit[1].map(c => {
        const ar = c === 'name_en' ? 'name_ar' : `${c}_ar`;
        const stored = (column: string): string => {
          const own = FIXED[hit[0]]?.[column];
          return typeof own === 'function'
            ? String((own as (i: number) => unknown)(row))
            : wordOf(hit[0], column, row);
        };
        return [stored(c), stored(ar)];
      }),
    };
  if (s.description?.includes('Copy EXACTLY'))
    // an amount in pounds (f.pounds)
    return { value: String(key === 'compareAtPrice' ? 9000 + n : 500 + n * 7 + row) };
  if (/(At|Date)$/.test(key)) {
    const days = key.startsWith('exp') ? 400 + n : 100 + n;
    const d = new Date(T0 + days * 86_400_000).toISOString();
    return { value: /Date$/.test(key) ? d.slice(0, 10) : d };
  }
  if (/color$|^(fg|bg)$/i.test(key)) return { value: `#${(0xa1b200 + n * 17).toString(16)}` };
  if (/email/i.test(key)) return { value: `${tok}@example.test` };
  if (/phone|^whatsapp$/i.test(key)) return { value: `+2010${11000000 + n * 1237}` };
  if (/url$|link$|href/i.test(key) || LINKS.test(key))
    return { value: `https://example.test/${tok}` };
  if (/slug$/i.test(key)) return { value: tok };
  // long text is filled to its maximum, with a word at the very end: a card that cuts it fails
  const max = s.maxLength ?? 60;
  if (max < 300) return { value: tok };
  const body = `${tok} ${'word '.repeat(Math.ceil(max / 5))}`.slice(0, max - tok.length - 5).trim();
  return { value: `${body} ${tok}end` };
}
