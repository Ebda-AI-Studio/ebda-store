/**
 * The SHAPE of what a read tool hands the assistant's model (round 2, live retest 2026-12-07: 16 of 27 right).
 * Three faults lived in the shape, not in the data:
 *  1. The engine cuts every tool result at 4,000 characters and the Merchant MCP lists put the rows FIRST and the totals LAST, so a page of ten
 *     customers (or ten orders with their delivery block) lost its total: the model counted the rows it saw ("at least 9", true 27). Now every list
 *     starts with its exact total, and the rows are slim enough for a page to fit (`fitsEngineCut` is the guard's eye, asserted by the tests).
 *  2. `previousRevenue` / `previousOrders` of the analytics read are the window of EQUAL LENGTH before the start (for "this month so far" on the
 *     20th: the 20 days before the 1st), not last month. They were handed over unnamed and the model called them "last month". Now the comparison
 *     is `comparedWith`, with its own dates and a plain label.
 *  3. An order status was a raw code (`confirmed`) and the model gave it its own meaning ("not shipped"). Now the status is the admin's own word in
 *     both languages (`ORDER_STATUS_WORDS`, parity-tested against the admin's `orders.status` messages).
 * Order rows carry NO shopper-written text (no customer name, no notes): a result with no untrusted text is `store-data`, so its amounts back
 * the answer's amounts (the engine's claim rail replaces an amount no store-data result backs with "see the Plans page").
 */

type Words = { ar: string; en: string };

/** The admin's own words for an order's status (apps/admin messages `orders.status`), Arabic + English. A parity test keeps both in step. */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export const ORDER_STATUS_WORDS: Readonly<Record<string, Words>> = {
  pending: { ar: 'قيد الانتظار', en: 'Pending' },
  awaiting_payment_confirmation: {
    ar: 'بانتظار تأكيد إنستاباي',
    en: 'Awaiting InstaPay confirmation',
  },
  confirmed: { ar: 'مؤكد', en: 'Confirmed' },
  processing: { ar: 'قيد المعالجة', en: 'Processing' },
  shipped: { ar: 'تم الشحن', en: 'Shipped' },
  delivered: { ar: 'تم التسليم', en: 'Delivered' },
  cancelled: { ar: 'ملغى', en: 'Cancelled' },
  refunded: { ar: 'مُسترد', en: 'Refunded' },
};
/** The admin's own words for a payment status (`orders.status.paid` / `unpaid` and the rest the orders page shows). */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export const PAYMENT_STATUS_WORDS: Readonly<Record<string, Words>> = {
  paid: { ar: 'مدفوع', en: 'Paid' },
  unpaid: { ar: 'غير مدفوع', en: 'Unpaid' },
  pending: { ar: 'قيد الانتظار', en: 'Pending' },
  refunded: { ar: 'مُسترد', en: 'Refunded' },
  failed: { ar: 'فشل', en: 'Failed' },
  completed: { ar: 'مدفوع', en: 'Paid' },
  cod_pending: { ar: 'الدفع عند الاستلام', en: 'Cash on delivery' },
  partially_refunded: { ar: 'مُسترد جزئيًا', en: 'Partly refunded' },
  disputed: { ar: 'متنازع عليه', en: 'Disputed' },
  processing: { ar: 'قيد المعالجة', en: 'Processing' },
  cancelled: { ar: 'ملغى', en: 'Cancelled' },
  expired: { ar: 'منتهي', en: 'Expired' },
};

const wordsOf = (table: Readonly<Record<string, Words>>, code: unknown): Words | undefined =>
  typeof code === 'string' ? table[code.toLowerCase()] : undefined;
/** `{ en, ar }` for a known status; an unknown code is passed through unchanged in both (never invented). */
const statusWords = (table: Readonly<Record<string, Words>>, code: unknown): Words | null =>
  typeof code === 'string' ? (wordsOf(table, code) ?? { ar: code, en: code }) : null;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
let cairoFormat: Intl.DateTimeFormat | undefined;
/** The store's calendar day (Africa/Cairo, with its summer time) of an instant, as YYYY-MM-DD. A UTC slice is the wrong day for 00:00-03:00 in Cairo. */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export function cairoDay(v: Date | string): string {
  cairoFormat ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }); // built on first use: nothing runs at Worker start-up
  return cairoFormat.format(typeof v === 'string' ? new Date(v) : v);
}
const day = (v: unknown): string | null => {
  if (v instanceof Date) return cairoDay(v);
  if (typeof v !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v; // already a calendar day
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? v : cairoDay(t);
};

/** The window a read names to the model: the period and its first and last Cairo day (the instants stay on the server). */
export function namedWindow(w: {
  period: string;
  from: string | null;
  to: string | null;
  timezone: string;
}): Rec {
  return {
    period: w.period,
    from: w.from ? cairoDay(w.from) : null,
    to: w.to ? cairoDay(w.to) : null,
    timezone: w.timezone,
  };
}

/** The exact number of rows a read matched: the list's own total (`pagination.total` / `meta.total`), else null (never the length of a page). */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export function totalOf(result: unknown): number | null {
  const r = rec(result);
  return num(rec(r.pagination).total) ?? num(rec(r.meta).total);
}

const orderRow = (o: unknown): Rec => {
  const r = rec(o);
  const d = rec(r.delivery);
  return {
    id: r.id,
    orderNumber: r.orderNumber,
    status: statusWords(ORDER_STATUS_WORDS, r.status),
    paymentStatus: statusWords(PAYMENT_STATUS_WORDS, r.paymentStatus),
    total: r.total,
    items: num(r.itemCount),
    placedOn: day(r.createdAt),
    shippedOn: day(d.shippedAt),
    deliveredOn: day(d.deliveredAt),
  };
};

const ORDER_STATUS_NOTE =
  "`status` is the admin's own word for the order: say it exactly as given in the language of the question (Confirmed = the shop accepted it; it is NOT the same as shipped or delivered, which have their own words and dates).";

/** Rows the model did not see: it must say there are more, and never read a most/least off a page in another order. */
function notShown(total: number | null, shown: number): Rec {
  if (total === null || total <= shown) return {};
  return {
    notShown: total - shown,
    pageNote: `Only ${shown} of ${total} rows are here: say there are more. Call a row the most or least of something only if the list was sorted by that.`,
  };
}

/** admin_list_orders -> exact total first, slim rows. */
export function shapeOrdersList(result: unknown, window?: unknown, statusFilter?: unknown): Rec {
  const r = rec(result);
  const rows = arr(r.orders).map(orderRow);
  const total = totalOf(result);
  return {
    ...(window ? { window } : {}),
    ...(typeof statusFilter === 'string' && Object.hasOwn(ORDER_STATUS_WORDS, statusFilter)
      ? { statusFilter }
      : {}),
    orderCount: total ?? rows.length,
    countIsExact: total !== null,
    shown: rows.length,
    ...notShown(total, rows.length),
    note: ORDER_STATUS_NOTE,
    orders: rows,
  };
}

/**
 * admin_get_order -> the figures a merchant asks of one order. EVERY value is ours: numbers, dates, statuses from our fixed lists, amounts written by
 * money.ts and our own order number. No name, note, address, area, coupon text or product name (those can be typed by a shopper or come from an
 * import): they are in `shapeOrderDetails`, which stays an untrusted read. That is what lets this read be store data.
 */
export function shapeOrder(result: unknown): Rec {
  const r = rec(result);
  const items = arr(r.items);
  const delivery = rec(r.delivery);
  return {
    id: r.id,
    orderNumber: r.orderNumber,
    status: statusWords(ORDER_STATUS_WORDS, r.status),
    paymentStatus: statusWords(PAYMENT_STATUS_WORDS, r.paymentStatus),
    total: r.total,
    subtotal: r.subtotal,
    shipping: r.shipping,
    discount: r.discount,
    placedOn: day(r.createdAt),
    shippedOn: day(r.shippedAt ?? delivery.shippedAt),
    deliveredOn: day(r.deliveredAt ?? delivery.deliveredAt),
    itemCount: items.length,
    items: items.slice(0, 10).map(i => {
      const x = rec(i);
      return {
        quantity: x.quantity,
        price: x.price,
        total: x.total,
      };
    }),
    payments: arr(r.payments)
      .slice(0, 5)
      .map(p => {
        const x = rec(p);
        return {
          status: statusWords(PAYMENT_STATUS_WORDS, x.status),
          amount: x.amount,
        };
      }),
    note: ORDER_STATUS_NOTE,
  };
}

/** admin_list_customers -> the Customers page's own count first, slim rows. Names are shopper text: the result stays `untrusted`. */
export function shapeCustomers(result: unknown, searched: boolean, window?: Rec): Rec {
  const r = rec(result);
  const s = rec(r.summary);
  const rows = arr(r.customers).map(c => {
    const x = rec(c);
    return {
      customerRef: x.customerRef, // what get_customer takes; holds no email or phone (lib/customer-key.ts)
      name: x.name,
      isGuest: x.isGuest,
      orders: x.orderCount,
      totalSpent: x.totalSpent,
      lastOrderOn: day(x.lastOrderDate),
      segment: x.segment ?? null,
    };
  });
  const matching = totalOf(result);
  if (window)
    return {
      window,
      // never `totalCustomers`: these are only the customers who bought in the window
      customersWithSales: matching,
      countIsComplete: r.truncated !== true,
      shown: rows.length,
      ...notShown(matching, rows.length),
      note: 'Only orders placed in this window, minus refunds; unpaid cash-on-delivery orders are included, as on the Customers page. Name the window in the answer.',
      customers: rows,
    };
  return {
    // The number on the Customers page. A search narrows `matching`, never `totalCustomers`.
    totalCustomers: num(s.customers) ?? matching,
    ...(searched ? { matching } : {}),
    guests: num(s.guests),
    buyers: num(s.buyers),
    repeatBuyers: num(s.repeatBuyers),
    countIsComplete: r.truncated !== true,
    shown: rows.length,
    ...notShown(matching, rows.length),
    note: 'Any count of customers is `totalCustomers` (or `matching` for a search), never the number of rows shown (the list is cut at 10).',
    customers: rows,
  };
}

const DAY_MS = 86_400_000;
const PREVIOUS_KEYS = [
  'previousRevenue',
  'previousOrders',
  'previousCustomers',
  'previousProfit',
  'revenueChange',
  'ordersChange',
  'customersChange',
  'profitChange',
] as const;

/**
 * The dashboard's counts under names that say WHAT they count (row 3304: "11 products in total" was the 11 on sale of 15). Its
 * `totalProducts` is the active products, its `totalCustomers` the window's buyers: neither is a total.
 */
const COUNT_NAMES: Readonly<Record<string, string>> = {
  totalProducts: 'activeProducts',
  totalCustomers: 'customersWhoOrdered',
  allTimeCustomers: 'customersWhoEverOrdered',
};
const COUNT_NOTE =
  '`activeProducts` = products on sale: say "active" with it; all products: list_products. `customersWhoOrdered` = this window; `customersWhoEverOrdered` = with an order. For how many customers: list_customers.';
/** The threshold the dashboard read uses when the assistant names none. */
const LOW_STOCK_AT = 10;

/**
 * admin_get_analytics -> `stats` without the unnamed `previous*` / `*Change` figures, and `comparedWith`: the window those figures describe
 * (the window of equal length ending the instant before `window.from`), named with its dates.
 */
export function shapeAnalytics(
  result: unknown,
  window: { from: string | null; to: string | null }
): Rec {
  const r = rec(result);
  const stats = rec(r.stats);
  const keep: Rec = {};
  for (const [k, v] of Object.entries(stats))
    if (!(PREVIOUS_KEYS as readonly string[]).includes(k)) keep[COUNT_NAMES[k] ?? k] = v;
  const from = window.from ? new Date(window.from).getTime() : NaN;
  const to = window.to ? new Date(window.to).getTime() : NaN;
  let label = 'the period of the same length right before this one (not last month)';
  let cFrom: string | null = null;
  let cTo: string | null = null;
  if (Number.isFinite(from) && Number.isFinite(to)) {
    const len = to - from;
    cFrom = cairoDay(new Date(from - len));
    cTo = cairoDay(new Date(from - 1));
    const days = Math.max(1, Math.round((len + 1) / DAY_MS)); // a DST change makes one day 23 or 25 hours: rounding keeps the count
    label = `the ${days} day${days === 1 ? '' : 's'} right before this window (${cFrom} to ${cTo}). It is NOT last month and NOT the same period a month ago: for last month call this read again with period "last_month"`;
  }
  return {
    ...(r.currency ? { currency: r.currency } : {}),
    stats: keep,
    // the reply names these itself (ai-guard.ts): a count of 0 is not said alone while an order waits for its payment
    ...(r.waitingForPayment ? { waitingForPayment: r.waitingForPayment } : {}),
    countNote: COUNT_NOTE,
    // the list below is cut at 20 rows and sits past the engine's cut: the whole number is said here
    lowStockProducts: {
      count: num(rec(arr(r.lowStock)[0]).totalMatches) ?? arr(r.lowStock).length,
      atOrBelow: LOW_STOCK_AT,
    },
    comparedWith: {
      label,
      from: cFrom,
      to: cTo,
      revenue: stats.previousRevenue ?? null,
      orders: stats.previousOrders ?? null,
      customers: stats.previousCustomers ?? null,
      salesChangePercent: stats.revenueChange ?? null,
      ordersChangePercent: stats.ordersChange ?? null,
    },
    // no slugs or picture links, here or below: they pushed the rows past the engine's cut
    topProducts: arr(r.topProducts).map(p => {
      const { id, name, nameAr, revenue, quantity } = rec(p);
      return { id, name, nameAr, revenue, quantity };
    }),
    lowStock: arr(r.lowStock).map(p => {
      const x = rec(p);
      return { name: x.name, nameAr: x.nameAr ?? null, stock: x.inventory };
    }),
  };
}

/** The engine cuts a tool result at this many characters (loop.ts TOOL_RESULT_MAX): a total past it never reaches the model. */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export const ENGINE_TOOL_CUT = 4000;
/** True when the first `ENGINE_TOOL_CUT` characters of the serialised result still contain `needle` (the guard's eye for "the total is not cut"). */
// pq-allow(unused-export): asserted by tests/unit/assistant-read-shape.test.ts
export function survivesEngineCut(result: unknown, needle: string): boolean {
  return (JSON.stringify(result) ?? '').slice(0, ENGINE_TOOL_CUT).includes(needle);
}

/** admin_list_products -> exact total first, slim rows (stock = pieces left, the variant-aware figure the admin shows). */
export function shapeProducts(result: unknown, priceSorted = false): Rec {
  const r = rec(result);
  const rows = arr(r.products).map(p => {
    const x = rec(p);
    return {
      id: x.id,
      name: x.name,
      nameAr: x.nameAr ?? null,
      price: x.price,
      stock: x.trackInventory === false ? 'not tracked' : x.inventory,
      status: x.status,
      hasVariants: x.hasVariants === true,
    };
  });
  const total = totalOf(result);
  return {
    productCount: total ?? rows.length,
    countIsExact: total !== null,
    // the whole store's products per status, counted in its database (merchant-read.ts); the rows are only one page
    ...(r.countsByStatus
      ? {
          productCountIs:
            'every product, drafts and archived included. For "active products" say countsByStatus.active',
          countsByStatus: r.countsByStatus,
        }
      : {}),
    shown: rows.length,
    ...notShown(total, rows.length),
    // the guard reads this and tells the merchant which price was compared (ai-guard.ts)
    ...(priceSorted && arr(r.products).some(p => rec(p).otherVariantPrices === true)
      ? { priceBasis: 'product-price' }
      : {}),
    products: rows,
  };
}

/**
 * admin_get_product -> numbers, status, ids and the NAMES (product and variant) only. The description, facts, personalisation, SKU, barcode and
 * category text of a product can have been written by an import or a third party, so none of it is in a result that counts as store data.
 */
export function shapeProduct(result: unknown): Rec {
  const x = rec(result);
  return {
    id: x.id,
    name: x.name,
    nameAr: x.nameAr ?? null,
    status: x.status,
    price: x.price,
    compareAtPrice: x.compareAtPrice ?? null,
    costPrice: x.costPrice ?? null,
    inventory: x.inventory,
    trackInventory: x.trackInventory,
    hasVariants: x.hasVariants === true,
    variants: arr(x.variants).map(v => {
      const y = rec(v);
      return {
        id: y.id,
        name: y.name,
        price: y.price,
        inventory: y.inventory,
        isActive: y.isActive !== false,
      };
    }),
  };
}

/** The free-text side of one order (product names, delivery place): text a shopper or an import wrote, so the read that returns it stays untrusted. */
export function shapeOrderDetails(result: unknown): Rec {
  const r = rec(result);
  const d = rec(r.delivery);
  return {
    orderNumber: r.orderNumber,
    area: d.area ?? d.governorate ?? null,
    items: arr(r.items)
      .slice(0, 10)
      .map(i => {
        const x = rec(i);
        return { product: x.productName, variant: x.variantName ?? null, quantity: x.quantity };
      }),
    couponCode: r.couponCode ?? null,
  };
}
