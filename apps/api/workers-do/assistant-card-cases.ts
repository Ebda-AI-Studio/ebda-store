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
const SPECIAL: Record<number, string> = { 3: 'Ring', 4: 'Gold Ring', 5: 'Twin', 6: 'Twin' };
/** Columns of the seeded world that need a real status, amount or shape. */
export const FIXED: Fixed = {
  products: {
    name: i => SPECIAL[i as number] ?? wordOf('products', 'name', i as number),
    name_ar: i => SPECIAL[i as number] ?? wordOf('products', 'name_ar', i as number),
    inventory: 500,
    status: 'active',
  },
  categories: { is_active: 1 },
};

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
  product_set_categories: [{ skip: ['changes'] }, { skip: ['productIds', 'categoryIds'] }],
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
  const single = key
    .replace(/Ids$/, 'Id')
    .replace(/^(crossSell|upsell|scope)ProductId$/, 'productId');
  const hit = IDS[single];
  if (hit)
    return {
      value: idOf(hit[0], row),
      // the Arabic card may say the Arabic name of the same record
      names: hit[1].map(c => {
        const ar = c === 'name_en' ? 'name_ar' : `${c}_ar`;
        const special = hit[0] === 'products' ? SPECIAL[row] : undefined;
        return special ? [special] : [wordOf(hit[0], c, row), wordOf(hit[0], ar, row)];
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
