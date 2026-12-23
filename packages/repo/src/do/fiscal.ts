// DO port of the fiscal documents (INFRA-CF-1 PR R2, Ruling CF-R2-1): `FiscalDocumentService.issueSaleDocument`,
// `issueRefundDocument`, `cancelSaleDocument` and `allocateSerial` (apps/api/src/services/fiscal-document.service.ts), with the
// pure helpers they call (`buildSaleLines`, `documentBalance`, shared `groupOrderLinesForDisplay` / `orderAddressLines`,
// api `priceLineLabel` / `struckListPrice`). The Postgres file stays the reference: the contract test compares the documents
// field for field (number, payload, amounts), so a drift in any copy below fails the build.
//
// GAPLESS numbering: one counter row per (store, doc type), bumped with ONE upsert INSIDE the section that writes the document.
// The Durable Object is single-threaded and the section is one `transactionSync`, so concurrent issuers are serialised and a
// section that throws (an unbalanced invoice, a refused order) rolls the bump back with the document: no gaps, no duplicates.
import { MoneyError, type SyncSql } from './sync-sql';
import { mulDivRound } from './tax';
import { allocateLineVat } from './fiscal-lines';
import { deliveryFeeOfOrder } from './delivery-fee';

export type SaleDocType = 'tax_invoice' | 'receipt';
export type RefundDocType = 'credit_note' | 'refund_receipt';
const PREFIX: Record<SaleDocType | RefundDocType, string> = {
  tax_invoice: 'INV',
  receipt: 'RCT',
  credit_note: 'CRN',
  refund_receipt: 'RFR',
};
/** 7 years: must equal apps/api/src/config/retention.ts RETENTION_YEARS (Ruling RETENTION-1; legal minimum 5 + 2 buffer). */
const RETENTION_YEARS = 7;
const SALE_TYPES = "('tax_invoice', 'receipt')";
const REFUND_TYPES = "('credit_note', 'refund_receipt')";

export const fiscalNumber = (docType: keyof typeof PREFIX, serial: number): string =>
  `${PREFIX[docType]}-${String(serial).padStart(6, '0')}`;

export function retainUntil(issuedAt: number): number {
  const d = new Date(issuedAt);
  d.setUTCFullYear(d.getUTCFullYear() + RETENTION_YEARS);
  return d.getTime();
}

interface FiscalLine {
  kind: 'item' | 'bundle' | 'shipping' | 'cod_fee' | 'extra';
  description: string;
  descriptionAr?: string | null;
  sku?: string | null;
  quantity: number;
  unitPrice: number | null;
  amount: number;
  priceLabel?: string | null;
  priceLabelAr?: string | null;
  listPrice?: number | null;
  /** v2: per-line VAT rate / share and ETA item identity (see `allocateLineVat`). */
  vatRateBps?: number | null;
  vatAmount?: number | null;
  internalCode?: string | null;
  etaItemType?: 'EGS' | null;
  etaItemCode?: string | null;
}
interface FiscalDiscount {
  kind: 'coupon' | 'promotion' | 'loyalty' | 'other';
  label: string | null;
  amount: number;
}
/** An order line as the sale document reads it (camelCase, like the Prisma row the Postgres builder gets). */
interface SaleItem {
  id: string;
  productName: string;
  variantName: string | null;
  sku: string | null;
  quantity: number;
  price: number;
  total: number;
  bundleGroupId: string | null;
  bundleName: string | null;
  bundleNameAr: string | null;
  priceSource: string | null;
  priceTierMinQty: number | null;
  priceGroupApplied: boolean | null;
  listPrice: number | null;
  productNameAr: string | null;
}

// ---- pure helpers (copies, pinned by the contract test) ---------------------------------------------------------------

function priceLineLabel(
  i: {
    priceSource: string | null;
    priceTierMinQty: number | null;
    priceGroupApplied: boolean | null;
  },
  lang: 'en' | 'ar'
): string | null {
  if (i.priceSource === 'group') return lang === 'ar' ? 'سعر الجملة' : 'Wholesale price';
  if (i.priceSource !== 'tier') return null;
  const wholesale = i.priceGroupApplied === true;
  const name =
    lang === 'ar'
      ? wholesale
        ? 'سعر الجملة'
        : 'سعر الكمية'
      : wholesale
        ? 'Wholesale price'
        : 'Quantity price';
  if (i.priceTierMinQty == null) return name;
  return lang === 'ar'
    ? `${name}، ${i.priceTierMinQty}+ وحدة`
    : `${name}, ${i.priceTierMinQty}+ units`;
}

function struckListPrice(i: {
  priceSource: string | null;
  listPrice: number | null;
  price: number;
}): number | null {
  return i.priceSource && i.priceSource !== 'base' && i.listPrice != null && i.listPrice > i.price
    ? i.listPrice
    : null;
}

type Row =
  | { kind: 'item'; item: SaleItem }
  | { kind: 'bundle'; name: string; nameAr: string | null; total: number };
function groupLines(items: SaleItem[]): Row[] {
  const out: Row[] = [];
  const at = new Map<string, number>();
  for (const item of items) {
    if (item.bundleGroupId) {
      const idx = at.get(item.bundleGroupId);
      if (idx === undefined) {
        at.set(item.bundleGroupId, out.length);
        out.push({
          kind: 'bundle',
          name: item.bundleName || item.bundleNameAr || 'Bundle',
          nameAr: item.bundleNameAr || (item.bundleName ? null : 'باقة'),
          total: item.price * item.quantity,
        });
      } else {
        const existing = out[idx];
        if (existing.kind === 'bundle') existing.total += item.price * item.quantity;
      }
    } else out.push({ kind: 'item', item });
  }
  return out;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const pick = (locale: 'ar' | 'en', ar: string, en: string): string =>
  locale === 'ar' ? ar || en : en || ar;
/** shared `orderAddressLines` (the home country is Egypt / مصر). */
function addressLines(addr: Record<string, unknown> | null, locale: 'ar' | 'en'): string[] {
  if (!addr) return [];
  const street = str(addr.address1) || str(addr.street);
  const landmark = str(addr.address2) || str(addr.landmark);
  const area = pick(locale, str(addr.areaAr), str(addr.area));
  const city = pick(locale, str(addr.cityAr), str(addr.city));
  const governorate = pick(locale, str(addr.governorateAr), str(addr.governorate));
  const state = str(addr.state);
  const sep = locale === 'ar' ? '، ' : ', ';
  const parts: string[] = [];
  for (const p of [area || city, governorate || state]) if (p && !parts.includes(p)) parts.push(p);
  let locality = parts.join(sep);
  const postal = str(addr.postalCode);
  if (postal) locality = locality ? `${locality} ${postal}` : postal;
  const rawCountry = str(addr.country);
  const isHome =
    rawCountry === 'Egypt' || rawCountry === 'مصر' || rawCountry.toUpperCase() === 'EG';
  const country = isHome ? (locale === 'ar' ? 'مصر' : 'Egypt') : rawCountry;
  const label = locale === 'ar' ? 'علامة مميزة' : 'Landmark';
  return [street, landmark ? `${label}: ${landmark}` : '', locality, country].filter(l => !!l);
}

interface SaleOrder {
  orderNumber: string;
  createdAt: number;
  currency: string;
  subtotal: number;
  discount: number;
  couponDiscount: number;
  couponCode: string | null;
  promotionDiscount: number;
  loyaltyDiscount: number;
  loyaltyPointsRedeemed: number | null;
  shipping: number;
  codFee: number;
  extraAmount: number;
  extraAmountNote: string | null;
  tax: number;
  taxIncludedInPrice: boolean;
  taxRateBps: number | null;
  taxableAmount: number | null;
  total: number;
  sellerTaxRegistrationNumber: string | null;
  sellerTaxLegalName: string | null;
  shippingAddress: Record<string, unknown> | null;
  billingAddress: Record<string, unknown> | null;
  appliedPromotion: { name: string; nameAr: string | null } | null;
  items: SaleItem[];
  paymentStatus: string;
  /** what the document prints: the provider, or for a payment recorded by hand the way it came in (`cash`, `bank_transfer`) */
  paymentMethod: string | null;
  /** any payment row of the order is cash on delivery (not only the first) */
  hasCodPayment: boolean;
  /** any payment row of the order is an InstaPay transfer (INSTAPAY-RECEIPT-AT-PAYMENT-1: its receipt waits for the confirmation) */
  hasInstapayPayment: boolean;
}

export function buildSaleLines(order: SaleOrder): {
  lines: FiscalLine[];
  discounts: FiscalDiscount[];
} {
  const lines: FiscalLine[] = [];
  for (const row of groupLines(order.items)) {
    if (row.kind === 'bundle') {
      lines.push({
        kind: 'bundle',
        description: row.name,
        descriptionAr: row.nameAr ?? null,
        quantity: 1,
        unitPrice: null,
        amount: row.total,
      });
      continue;
    }
    const it = row.item;
    lines.push({
      kind: 'item',
      description: `${it.productName}${it.variantName ? ` · ${it.variantName}` : ''}`,
      descriptionAr: it.productNameAr
        ? `${it.productNameAr}${it.variantName ? ` · ${it.variantName}` : ''}`
        : null,
      sku: it.sku ?? null,
      quantity: it.quantity,
      unitPrice: it.price,
      amount: it.total,
      priceLabel: priceLineLabel(it, 'en'),
      priceLabelAr: priceLineLabel(it, 'ar'),
      listPrice: struckListPrice(it),
    });
  }
  if (order.extraAmount > 0)
    lines.push({
      kind: 'extra',
      description: order.extraAmountNote || 'Additional charge',
      descriptionAr: order.extraAmountNote || 'مبلغ إضافي',
      quantity: 1,
      unitPrice: order.extraAmount,
      amount: order.extraAmount,
    });
  if (order.shipping > 0)
    lines.push({
      kind: 'shipping',
      description: 'Shipping',
      descriptionAr: 'الشحن',
      quantity: 1,
      unitPrice: order.shipping,
      amount: order.shipping,
    });
  if (order.codFee > 0)
    lines.push({
      kind: 'cod_fee',
      description: 'Cash on delivery fee',
      descriptionAr: 'رسوم الدفع عند الاستلام',
      quantity: 1,
      unitPrice: order.codFee,
      amount: order.codFee,
    });
  const coupon = order.couponDiscount ?? 0;
  const promotion = order.promotionDiscount ?? 0;
  const loyalty = order.loyaltyDiscount ?? 0;
  const other = Math.max(0, order.discount - coupon - promotion - loyalty);
  const discounts: FiscalDiscount[] = [];
  if (coupon > 0) discounts.push({ kind: 'coupon', label: order.couponCode, amount: coupon });
  if (promotion > 0)
    discounts.push({
      kind: 'promotion',
      label: order.appliedPromotion?.name ?? null,
      amount: promotion,
    });
  if (loyalty > 0)
    discounts.push({
      kind: 'loyalty',
      label: order.loyaltyPointsRedeemed ? String(order.loyaltyPointsRedeemed) : null,
      amount: loyalty,
    });
  if (other > 0) discounts.push({ kind: 'other', label: null, amount: other });
  return { lines, discounts };
}

const documentBalance = (i: {
  lines: FiscalLine[];
  discounts: FiscalDiscount[];
  vat: number;
  taxIncludedInPrice: boolean;
  total: number;
}): number =>
  i.lines.reduce((n, l) => n + l.amount, 0) -
  i.discounts.reduce((n, d) => n + d.amount, 0) +
  (i.taxIncludedInPrice ? 0 : i.vat) -
  i.total;

// ---- the counter ------------------------------------------------------------------------------------------------------

function allocateSerial(
  db: SyncSql,
  storeId: string,
  docType: SaleDocType | RefundDocType,
  now: number
): number {
  db.run(
    `INSERT INTO fiscal_document_counters (store_id, doc_type, last_serial, updated_at) VALUES (?, ?, 1, ?)
     ON CONFLICT (store_id, doc_type) DO UPDATE SET last_serial = last_serial + 1, updated_at = excluded.updated_at`,
    [storeId, docType, now]
  );
  const serial = Number(
    db.all('SELECT last_serial FROM fiscal_document_counters WHERE store_id = ? AND doc_type = ?', [
      storeId,
      docType,
    ])[0]?.last_serial
  );
  if (!Number.isSafeInteger(serial) || serial < 1)
    throw new MoneyError('FISCAL_SERIAL_FAILED', 'Could not allocate a document number', 500);
  return serial;
}

const json = (v: unknown): Record<string, unknown> | null => {
  try {
    const o = JSON.parse(String(v ?? 'null'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const nul = (v: unknown): number | null => (typeof v === 'number' ? v : null);

function loadSaleOrder(db: SyncSql, storeId: string, orderId: string): SaleOrder | null {
  const o = db.all('SELECT * FROM orders WHERE id = ? AND store_id = ?', [orderId, storeId])[0];
  if (!o) return null;
  const items = db
    .all(
      `SELECT i.*, p.name_ar AS product_name_ar FROM order_items i LEFT JOIN products p ON p.id = i.product_id
       WHERE i.order_id = ? ORDER BY i.rowid`,
      [orderId]
    )
    .map(
      (i): SaleItem => ({
        id: i.id as string,
        productName: i.product_name as string,
        variantName: (i.variant_name as string | null) ?? null,
        sku: (i.sku as string | null) ?? null,
        quantity: num(i.quantity),
        price: num(i.price),
        total: num(i.total),
        bundleGroupId: (i.bundle_group_id as string | null) ?? null,
        bundleName: (i.bundle_name as string | null) ?? null,
        bundleNameAr: (i.bundle_name_ar as string | null) ?? null,
        priceSource: (i.price_source as string | null) ?? null,
        priceTierMinQty: nul(i.price_tier_min_qty),
        priceGroupApplied: i.price_group_applied == null ? null : i.price_group_applied === 1,
        listPrice: nul(i.list_price),
        productNameAr: (i.product_name_ar as string | null) ?? null,
      })
    );
  const promo = o.applied_promotion_id
    ? db.all('SELECT name, name_ar FROM promotions WHERE id = ?', [o.applied_promotion_id])[0]
    : undefined;
  // The payment that actually settled the order (a completed one, oldest first), else the first row (placement, before any
  // settlement): a COD order paid through a gateway payment link must not print `cod` on its immutable receipt.
  const pay = db.all(
    "SELECT provider, method FROM payments WHERE order_id = ? ORDER BY (status = 'completed') DESC, rowid LIMIT 1",
    [orderId]
  )[0];
  return {
    orderNumber: o.order_number as string,
    createdAt: num(o.created_at),
    currency: o.currency as string,
    subtotal: num(o.subtotal),
    discount: num(o.discount),
    couponDiscount: num(o.coupon_discount),
    couponCode: (o.coupon_code as string | null) ?? null,
    promotionDiscount: num(o.promotion_discount),
    loyaltyDiscount: num(o.loyalty_discount),
    loyaltyPointsRedeemed: nul(o.loyalty_points_redeemed),
    shipping: num(o.shipping),
    codFee: num(o.cod_fee),
    extraAmount: num(o.extra_amount),
    extraAmountNote: (o.extra_amount_note as string | null) ?? null,
    tax: num(o.tax),
    taxIncludedInPrice: o.tax_included_in_price === 1,
    taxRateBps: nul(o.tax_rate_bps),
    taxableAmount: nul(o.taxable_amount),
    total: num(o.total),
    sellerTaxRegistrationNumber: (o.seller_tax_registration_number as string | null) ?? null,
    sellerTaxLegalName: (o.seller_tax_legal_name as string | null) ?? null,
    shippingAddress: json(o.shipping_address),
    billingAddress: json(o.billing_address),
    appliedPromotion: promo
      ? { name: promo.name as string, nameAr: (promo.name_ar as string | null) ?? null }
      : null,
    items,
    // WORDS-HAND-PAID-1222: a payment recorded by hand is stored under `cod`; its method says how the money really came in
    paymentMethod:
      pay?.provider === 'cod' && (pay.method === 'cash' || pay.method === 'bank_transfer')
        ? pay.method
        : ((pay?.provider as string | undefined) ?? null),
    hasCodPayment:
      db.all("SELECT 1 AS x FROM payments WHERE order_id = ? AND provider = 'cod' LIMIT 1", [
        orderId,
      ]).length > 0,
    hasInstapayPayment:
      db.all("SELECT 1 AS x FROM payments WHERE order_id = ? AND provider = 'instapay' LIMIT 1", [
        orderId,
      ]).length > 0,
    paymentStatus: (o.payment_status as string | undefined) ?? 'unpaid',
  };
}

function buyerName(order: SaleOrder): string {
  const b = (order.billingAddress ?? order.shippingAddress ?? {}) as Record<string, unknown>;
  const s = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const first = (typeof b.firstName === 'string' && b.firstName) || (s.firstName as string) || '';
  const last = (typeof b.lastName === 'string' && b.lastName) || (s.lastName as string) || '';
  return `${first} ${last}`.trim();
}

interface DocRow {
  id: string;
  doc_type: string;
  serial: number;
  number: string;
  status: string;
  issued_at: number;
  net_amount: number;
  vat_amount: number;
  total_amount: number;
  vat_rate_bps: number | null;
  seller_trn: string | null;
  currency: string;
  payload: string;
  [k: string]: unknown;
}
const saleDoc = (db: SyncSql, storeId: string, orderId: string): DocRow | undefined =>
  db.all(
    `SELECT * FROM fiscal_documents WHERE store_id = ? AND order_id = ? AND doc_type IN ${SALE_TYPES}`,
    [storeId, orderId]
  )[0] as DocRow | undefined;

/**
 * The sale document (tax invoice or receipt) of an order, INSIDE the caller's section. Idempotent: an order already holding a
 * sale document gets that one back. Throws (rolling the section, and with it the order, back) when the document would not
 * balance: an invoice whose lines do not add up is never issued.
 */
export function issueSaleDocument(
  db: SyncSql,
  /** `cod`: placement of a cash-on-delivery order (its payment row is created later, so it cannot be read here yet). */
  a: {
    storeId: string;
    orderId: string;
    now: number;
    cod?: boolean;
    /** `instapay`: placement of an InstaPay order (its payment row is created later); the receipt waits for the merchant's confirmation. */
    instapay?: boolean;
    collected?: boolean;
  }
): { id: string; number: string; docType: SaleDocType } | null {
  const { storeId, orderId, now } = a;
  const existing = saleDoc(db, storeId, orderId);
  if (existing)
    return { id: existing.id, number: existing.number, docType: existing.doc_type as SaleDocType };
  const order = loadSaleOrder(db, storeId, orderId);
  if (!order) throw new MoneyError('ORDER_NOT_FOUND', 'Order not found', 404);
  const store = db.all('SELECT name, address, phone, email FROM store_profile WHERE store_id = ?', [
    storeId,
  ])[0];
  if (!store) throw new MoneyError('STORE_NOT_FOUND', 'Store not found', 404);

  const isTaxInvoice = !!order.sellerTaxRegistrationNumber;
  const docType: SaleDocType = isTaxInvoice ? 'tax_invoice' : 'receipt';
  // v2 (twin of the Postgres issuer): the ETA seller fields when the store has a connection, and per-line VAT + item codes. A failed read never aborts the issue.
  const eta = ((): {
    branch_code: string | null;
    activity_code: string | null;
    pos_serial: string | null;
    default_item_code: string | null;
    address: unknown;
  } | null => {
    try {
      const r = db.all(
        'SELECT branch_code, activity_code, pos_serial, default_item_code, address FROM eta_connections WHERE store_id = ? LIMIT 1',
        [storeId]
      )[0];
      return r ? (r as never) : null;
    } catch {
      return null;
    }
  })();
  const { lines: baseLines, discounts } = buildSaleLines(order);
  const shares = allocateLineVat(
    baseLines,
    order.discount,
    order.tax,
    order.taxRateBps,
    order.taxIncludedInPrice
  ).shares;
  const etaItemCode = eta?.default_item_code ?? null;
  const lines: FiscalLine[] = baseLines.map((l, i) => ({
    ...l,
    ...(shares ? { vatRateBps: shares[i]!.vatRateBps, vatAmount: shares[i]!.vatAmount } : {}),
    internalCode: l.sku ?? null,
    etaItemType:
      etaItemCode && (l.kind === 'item' || l.kind === 'bundle') ? ('EGS' as const) : null,
    etaItemCode: etaItemCode && (l.kind === 'item' || l.kind === 'bundle') ? etaItemCode : null,
  }));
  const off = documentBalance({
    lines,
    discounts,
    vat: order.tax,
    taxIncludedInPrice: order.taxIncludedInPrice,
    total: order.total,
  });
  // The balance is checked BEFORE the cash-on-delivery deferral below, so an order whose total does not match its lines is
  // refused at PLACEMENT exactly as before: it can never reach the collection step with a document that cannot be issued.
  if (off !== 0)
    throw new MoneyError(
      'INVOICE_UNBALANCED',
      'The order total does not match its lines; the invoice was not issued',
      500
    );
  // Ruling COD-RECEIPT-NUMBER-AT-PAYMENT-1: a receipt says money was received. An unpaid cash-on-delivery order gets NO
  // receipt number at placement (its order number is its confirmation number); the RCT- serial is allocated when the cash is
  // collected, by the settle paths calling this again. A tax invoice is a tax document, not a payment proof: it still issues now.
  // `collected`: the caller knows the cash was taken although the order has since moved on (refunded): the receipt is due.
  // INSTAPAY-RECEIPT-AT-PAYMENT-1 extends the same rule to a transfer: the RCT- serial is allocated when the merchant confirms the
  // money arrived (`confirmInstapay`, same section). An order that already holds a number (placed before this ruling) returned
  // it above, so confirming it never issues a second one.
  if (
    !isTaxInvoice &&
    (a.cod === true || order.hasCodPayment || a.instapay === true || order.hasInstapayPayment) &&
    order.paymentStatus !== 'paid' &&
    a.collected !== true
  )
    return null;
  const taxable =
    order.taxableAmount ??
    Math.max(
      0,
      order.subtotal -
        order.discount +
        order.shipping +
        order.codFee +
        order.extraAmount -
        (order.taxIncludedInPrice ? order.tax : 0)
    );
  const serial = allocateSerial(db, storeId, docType, now);
  const payload = {
    version: 2,
    orderNumber: order.orderNumber,
    orderDate: new Date(order.createdAt).toISOString(),
    currency: order.currency,
    isTaxInvoice,
    seller: {
      name: store.name as string,
      legalName: order.sellerTaxLegalName,
      trn: order.sellerTaxRegistrationNumber,
      address: (store.address as string | null) ?? null,
      phone: (store.phone as string | null) ?? null,
      email: (store.email as string | null) ?? null,
      ...(eta
        ? {
            branchCode: eta.branch_code,
            activityCode: eta.activity_code,
            posSerial: eta.pos_serial,
            branchAddress: json(eta.address),
          }
        : {}),
    },
    // PDPL minimisation (ruling MONEYB-4): only a tax invoice names the buyer and address.
    buyer: isTaxInvoice
      ? {
          name: buyerName(order),
          addressAr: addressLines(order.shippingAddress, 'ar'),
          addressEn: addressLines(order.shippingAddress, 'en'),
        }
      : { name: '', addressAr: [], addressEn: [] },
    lines,
    discounts,
    totals: {
      subtotal: order.subtotal,
      discount: order.discount,
      shipping: order.shipping,
      codFee: order.codFee,
      extra: order.extraAmount,
      taxable,
      vat: order.tax,
      vatRateBps: order.taxRateBps,
      taxIncludedInPrice: order.taxIncludedInPrice,
      total: order.total,
    },
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
  };
  const id = crypto.randomUUID();
  const number = fiscalNumber(docType, serial);
  db.run(
    `INSERT INTO fiscal_documents (id, store_id, order_id, doc_type, serial, number, issued_at, currency, net_amount, vat_amount, total_amount, vat_rate_bps, seller_trn, payload, retain_until, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      storeId,
      orderId,
      docType,
      serial,
      number,
      now,
      order.currency,
      taxable,
      order.tax,
      order.total,
      order.taxRateBps,
      order.sellerTaxRegistrationNumber,
      JSON.stringify(payload),
      retainUntil(now),
      now,
    ]
  );
  return { id, number, docType };
}

/**
 * Cancel the sale document of an order that never took money. Keeps the number and the document (Art. 37). A no-op (null)
 * when there is none or it is already cancelled.
 */
export function cancelSaleDocument(
  db: SyncSql,
  a: { storeId: string; orderId: string; now: number }
): { number: string } | null {
  const doc = saleDoc(db, a.storeId, a.orderId);
  if (!doc || doc.status === 'cancelled') return null;
  db.run(
    "UPDATE fiscal_documents SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND store_id = ?",
    [a.now, doc.id, a.storeId]
  );
  return { number: doc.number };
}

/** One COD order's receipt outcome at collection: `issued` (it holds the number now, or already did) or `pending`. */
export interface CodReceiptResult {
  orderId: string;
  orderNumber: string;
  status: 'issued' | 'pending';
  number?: string;
  error?: string;
}

/** A COD payment row that is neither open nor dead: the cash was collected (it may have been refunded since). */
const orderHadCodCash = (db: SyncSql, orderId: string): boolean =>
  db.all(
    `SELECT 1 AS x FROM payments WHERE order_id = ?
       AND ((provider = 'cod' AND status NOT IN ('cod_pending', 'cancelled', 'failed', 'expired'))
         OR (provider = 'instapay' AND status IN ('completed', 'refunded', 'partially_refunded'))) LIMIT 1`,
    [orderId]
  ).length > 0;

/** Which deferred-receipt method the order carries (cash on delivery wins over a transfer), or null when it carries neither. */
export const deferredReceiptMethod = (db: SyncSql, orderId: string): 'cod' | 'instapay' | null => {
  const rows = db.all(
    "SELECT DISTINCT provider FROM payments WHERE order_id = ? AND provider IN ('cod', 'instapay')",
    [orderId]
  );
  if (rows.some(r => r.provider === 'cod')) return 'cod';
  return rows.length > 0 ? 'instapay' : null;
};

/**
 * Issue the RCT- receipt of an order whose cash was just recorded, in its OWN savepoint: a failure rolls back only the
 * receipt (no serial burnt, no half document) and is REPORTED, never thrown, so the cash fact is never aborted by a receipt
 * problem (money-fact rule: record, report). A `pending` order is exactly "paid + COD payment row + no sale document", which
 * the hourly repair and a re-submitted bulk mark-paid both complete. Idempotent per order. Every DO path that turns an order
 * paid calls this inside its own section: mark-paid, delivered, a gateway webhook on a COD order (payment link), a courier
 * statement.
 */
export function issueCodReceiptTolerant(
  db: SyncSql,
  storeId: string,
  orderId: string,
  orderNumber: string,
  now: number,
  /**
   * A LATE receipt (the repair, a re-run of mark-paid): returns completed while it was missing got no document of their own
   * (there was no receipt to credit), so theirs are issued with it, in the same savepoint: both or neither. An order whose
   * return documents fail stays pending and is tried again, never left with a receipt for money that went back.
   */
  late = false
): CodReceiptResult {
  try {
    const doc = db.transactionSync(() => {
      const sale = issueSaleDocument(db, { storeId, orderId, now });
      if (sale && late) issueReturnDocuments(db, { storeId, orderId, now });
      return sale;
    });
    if (!doc) return { orderId, orderNumber, status: 'pending', error: 'receipt not yet due' };
    return { orderId, orderNumber, status: 'issued', number: doc.number };
  } catch (err) {
    return {
      orderId,
      orderNumber,
      status: 'pending',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * The credit note (tax invoice) or refund receipt (receipt) of a refund. `refundRef` is the idempotency key of the refund
 * event: the same refund never gets two documents. The amount is capped at what is still un-credited on the sale document and
 * its VAT is the sale document's VAT share of that amount (the last credit takes exactly what is left). Null when there is
 * no sale document (legacy order) or nothing is left to credit.
 */
export function issueRefundDocument(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    refundRef: string;
    /**
     * `refunded`: the order-aware whole-order event. A cancelled / refunded order credits what is left of the sale
     * (`remaining`, key `refundRef`). An order that still STANDS gets one document per completed return, for what that
     * return gave back, keyed on the return id (`issueReturnDocuments`).
     */
    amount: number | 'remaining' | 'refunded';
    reason?: string | null;
    now: number;
    /**
     * The delivery fee choice the refund plan of one RETURN recorded (`returnId` is that return's refund ref): only then does that
     * return's document state the delivery fee as its own line. Absent = no delivery line.
     */
    deliveryFeeOf?: { returnId: string; choice: 'returned' | 'kept' };
    /** called when a COD order's pending sale document could not be issued at refund time */
    onRefundWithoutDocument?: (x: { orderId: string; error: string }) => void;
  }
): { number: string; docType: RefundDocType } | null {
  const { storeId, orderId, refundRef, now } = a;
  if (a.amount === 'refunded') {
    const st = db.all('SELECT status FROM orders WHERE id = ? AND store_id = ?', [
      orderId,
      storeId,
    ])[0];
    if (st && st.status !== 'cancelled' && st.status !== 'refunded')
      return issueReturnDocuments(db, a);
  }
  const dup = db.all(
    'SELECT number, doc_type FROM fiscal_documents WHERE store_id = ? AND refund_ref = ?',
    [storeId, refundRef]
  )[0];
  if (dup) return { number: dup.number as string, docType: dup.doc_type as RefundDocType };
  let sale = saleDoc(db, storeId, orderId);
  if (!sale && orderHadCodCash(db, orderId)) {
    // The cash of a COD order was collected but its receipt is still pending (a failed issue not repaired yet) and the order is
    // now being refunded: the sale document must exist before a refund document can credit it. Issue it now (same section);
    // if that cannot be done the refund is still recorded without a document, as for a legacy order (never aborted).
    try {
      db.transactionSync(() => issueSaleDocument(db, { storeId, orderId, now, collected: true }));
    } catch (err) {
      // The order is about to be refunded, which every repair and count of pending receipts skips: report it HERE, with the
      // ids only (no buyer data), and let the daily stale count include it.
      a.onRefundWithoutDocument?.({
        orderId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    sale = saleDoc(db, storeId, orderId);
  }
  if (!sale) return null;
  const prior = db.all(
    `SELECT total_amount, vat_amount FROM fiscal_documents WHERE store_id = ? AND order_id = ? AND doc_type IN ${REFUND_TYPES}`,
    [storeId, orderId]
  );
  const creditedTotal = prior.reduce((n, d) => n + num(d.total_amount), 0);
  const creditedVat = prior.reduce((n, d) => n + num(d.vat_amount), 0);
  const remaining = Math.max(0, sale.total_amount - creditedTotal);
  const requested = typeof a.amount === 'number' ? Math.max(0, a.amount) : remaining;
  const total = Math.min(requested, remaining);
  if (total <= 0) return null;
  const vat =
    total === remaining
      ? Math.max(0, sale.vat_amount - creditedVat)
      : sale.total_amount > 0
        ? Math.min(
            Math.max(0, sale.vat_amount - creditedVat),
            mulDivRound(total, sale.vat_amount, sale.total_amount)
          )
        : 0;
  const salePayload = JSON.parse(sale.payload) as {
    orderNumber: string;
    seller: unknown;
    buyer?: { name?: string };
    paymentMethod?: string | null;
  };
  const docType: RefundDocType = sale.doc_type === 'tax_invoice' ? 'credit_note' : 'refund_receipt';
  // The delivery fee as its own line (REFUND-DELIVERY-FEE-1216): how much of THIS credit is the delivery fee (shipping and the VAT on
  // it, the same calculation the refund plan uses), and, once every good is credited, how much of it the shop kept. Said only when
  // there is something to say: a partial return of goods, or an order with no delivery fee, adds no line.
  const orderRow = db.all(
    `SELECT subtotal, discount, tax, tax_included_in_price, taxable_amount, shipping FROM orders WHERE id = ? AND store_id = ?`,
    [orderId, storeId]
  )[0];
  const fee = orderRow ? deliveryFeeOfOrder(orderRow) : 0;
  // Said ONLY when the refund plan of THIS document recorded an explicit choice (the merchant's 'returned' or 'kept', sent with the
  // completion of this return). A whole-order event, an amount-only refund (goodwill, provider dashboard, InstaPay) or any document
  // without a recorded choice prints no delivery line at all: it is never worked out from amounts, which an earlier credit can skew.
  const choice =
    a.deliveryFeeOf && a.deliveryFeeOf.returnId === refundRef ? a.deliveryFeeOf.choice : undefined;
  const deliveryFee =
    fee > 0 && choice
      ? { total: fee, refunded: choice === 'returned' ? fee : 0, kept: choice === 'kept' ? fee : 0 }
      : null;
  const serial = allocateSerial(db, storeId, docType, now);
  const payload = {
    version: 2,
    orderNumber: salePayload.orderNumber,
    currency: sale.currency,
    isTaxInvoice: sale.doc_type === 'tax_invoice',
    seller: salePayload.seller,
    buyerName: salePayload.buyer?.name ?? '',
    original: {
      number: sale.number,
      issuedAt: new Date(sale.issued_at).toISOString(),
      total: sale.total_amount,
      vat: sale.vat_amount,
    },
    reason: a.reason ?? null,
    scope: total === sale.total_amount ? 'full' : 'partial',
    totals: { net: total - vat, vat, total, vatRateBps: sale.vat_rate_bps },
    paymentMethod: salePayload.paymentMethod ?? null,
    ...(deliveryFee ? { deliveryFee } : {}),
  };
  const number = fiscalNumber(docType, serial);
  db.run(
    `INSERT INTO fiscal_documents (id, store_id, order_id, doc_type, serial, number, issued_at, original_document_id, original_number, original_issued_at, currency, net_amount, vat_amount, total_amount, vat_rate_bps, seller_trn, payload, refund_ref, retain_until, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      storeId,
      orderId,
      docType,
      serial,
      number,
      now,
      sale.id,
      sale.number,
      sale.issued_at,
      sale.currency,
      total - vat,
      vat,
      total,
      sale.vat_rate_bps,
      sale.seller_trn,
      JSON.stringify(payload),
      refundRef,
      retainUntil(now),
      now,
    ]
  );
  return { number, docType };
}

/**
 * The refund documents of a STANDING order's completed returns: one per return, keyed on the return id, the same key its own
 * item-level event uses, so a return is credited once whichever event runs first and a replay issues nothing. Money refunded
 * outside a return (a card, dashboard or InstaPay amount) gets its document from its own event and is never counted here: it
 * may still be in flight, and the provider may yet refuse it. The return of every line also gave back what the order had
 * spent from the customer wallet (`order_payment_reversal`, no event of its own), so its document states both.
 */
function issueReturnDocuments(
  db: SyncSql,
  a: Omit<Parameters<typeof issueRefundDocument>[1], 'refundRef' | 'amount'>
): { number: string; docType: RefundDocType } | null {
  const { storeId, orderId } = a;
  const walletBack = num(
    db.all(
      `SELECT COALESCE(SUM(amount), 0) AS s FROM wallet_transactions
        WHERE store_id = ? AND order_id = ? AND type = 'order_payment_reversal' AND amount > 0`,
      [storeId, orderId]
    )[0]?.s
  );
  let last: { number: string; docType: RefundDocType } | null = null;
  for (const r of db.all(
    `SELECT r.id, r.refund_amount,
            NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = r.order_id AND oi.quantity >
              COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.return_id = r.id AND ri.order_item_id = oi.id), 0)
            ) AS every_line
       FROM returns r
      WHERE r.store_id = ? AND r.order_id = ? AND r.status = 'completed' AND r.type IN ('return', 'refund')
      ORDER BY r.refunded_at, r.id`,
    [storeId, orderId]
  )) {
    const amount = num(r.refund_amount) + (r.every_line ? walletBack : 0);
    if (amount > 0)
      last = issueRefundDocument(db, { ...a, refundRef: r.id as string, amount }) ?? last;
  }
  return last;
}

/**
 * The fiscal step of a WHOLE-order cancel / refund (the `fiscal-document` step of the `order/refunded` fanout, ruling
 * MONEYB-1), inside the reversal's section: a sale that took no money keeps its number, marked cancelled; one that took money
 * gets the credit note (tax invoice) or refund receipt (receipt) for what is left, keyed `order:<id>:full` so a replay issues
 * nothing new; an order that still stands after a return of every line gets the document of that return. Money was taken when the order is paid / refunded or any payment completed, refunded or was partly refunded.
 */
export function settleFiscalOnReversal(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    now: number;
    /** the delivery fee choice of the return being completed (see `issueRefundDocument`) */
    deliveryFeeOf?: { returnId: string; choice: 'returned' | 'kept' };
  }
): void {
  const o = db.all('SELECT payment_status FROM orders WHERE id = ? AND store_id = ?', [
    a.orderId,
    a.storeId,
  ])[0];
  if (!o) return;
  const pays = db.all(
    'SELECT status, refunded_amount, metadata FROM payments WHERE order_id = ? ORDER BY created_at DESC, rowid DESC',
    [a.orderId]
  );
  const taken =
    o.payment_status === 'paid' ||
    o.payment_status === 'refunded' ||
    pays.some(
      p =>
        p.status === 'completed' ||
        p.status === 'refunded' ||
        p.status === 'partially_refunded' ||
        num(p.refunded_amount) > 0
    );
  if (!taken) {
    cancelSaleDocument(db, a);
    return;
  }
  const reason = (json(pays[0]?.metadata)?.refundReason as string | undefined) ?? null;
  issueRefundDocument(db, {
    ...a,
    refundRef: `order:${a.orderId}:full`,
    amount: 'refunded',
    reason: typeof reason === 'string' ? reason : null,
  });
}
