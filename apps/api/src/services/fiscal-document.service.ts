import { prisma, withStore, type Prisma } from '@ebda/database';
import { withSavepoint } from '../lib/savepoint';
import { sendAlert } from './alerts.service';
import { RETENTION_YEARS } from '../config/retention';
import { priceLineLabel, struckListPrice } from '../lib/order-pricing';
import { groupOrderLinesForDisplay, mulDivRound, orderAddressLines } from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import logger from '../lib/logger';
import { storeDb } from '../lib/repo-factory';
import { allocateLineVat } from './fiscal-document-lines';
import { listFiscalDocuments, type FiscalListFilters } from './fiscal-document-list';

/**
 * Fiscal documents (rulings MONEYB-1, MONEYB-4).
 *
 * - Every sale gets ONE sale document at creation: a TAX INVOICE when the order
 *   froze a verified seller TRN (ruling TAX-2), otherwise a plain RECEIPT.
 * - Every refund (full or partial) of a sale that took money gets its own
 *   CREDIT NOTE (of a tax invoice) or REFUND RECEIPT (of a receipt), with its
 *   own serial, naming the original number and date (VAT Exec. Regs Art. 11;
 *   ETA credit-note `references`).
 * - A sale cancelled before any money was taken keeps its number, marked
 *   `cancelled` (UTPL 206/2020 Art. 37: cancelled originals are kept).
 *
 * Numbering: one gap-free counter per (store, document type), bumped with a
 * single upsert INSIDE the transaction that writes the document, so the number
 * and the document commit or roll back together. Never the random order number.
 *
 * Documents are immutable (DB trigger) and have no FK to stores/orders, so a
 * store deletion leaves them in place for 7 years (`retain_until`).
 */

export type FiscalDocTypeValue =
  | 'tax_invoice'
  | 'receipt'
  | 'credit_note'
  | 'refund_receipt'
  | 'order_record'
  | 'billing_record';

export const FISCAL_NUMBER_PREFIX: Record<
  'tax_invoice' | 'receipt' | 'credit_note' | 'refund_receipt',
  string
> = {
  tax_invoice: 'INV',
  receipt: 'RCT',
  credit_note: 'CRN',
  refund_receipt: 'RFR',
};

/** 7 years from the order date (Ruling RETENTION-1; the legal minimum is 5, see config/retention.ts). */
export const FISCAL_RETENTION_YEARS = RETENTION_YEARS; // Ruling RETENTION-1: one constant (config/retention.ts)

export function fiscalNumber(docType: keyof typeof FISCAL_NUMBER_PREFIX, serial: number): string {
  return `${FISCAL_NUMBER_PREFIX[docType]}-${String(serial).padStart(6, '0')}`;
}

export function retainUntil(issuedAt: Date): Date {
  const d = new Date(issuedAt);
  d.setUTCFullYear(d.getUTCFullYear() + FISCAL_RETENTION_YEARS);
  return d;
}

/** One printed line of a document. `amount` is the line total in minor units. */
export interface FiscalLine {
  kind: 'item' | 'bundle' | 'shipping' | 'cod_fee' | 'extra';
  description: string;
  descriptionAr?: string | null;
  sku?: string | null;
  quantity: number;
  unitPrice: number | null;
  amount: number;
  /** B2B: tier / wholesale label and the struck-through retail price, from the line's persisted snapshot. */
  priceLabel?: string | null;
  priceLabelAr?: string | null;
  listPrice?: number | null;
  /** v2: the line's own VAT rate / VAT share (minor units), see `allocateLineVat`. Absent on v1 payloads. */
  vatRateBps?: number | null;
  vatAmount?: number | null;
  /** v2: ETA item identity of the line (internal code = SKU; EGS code from the store's ETA connection). */
  internalCode?: string | null;
  etaItemType?: 'EGS' | null;
  etaItemCode?: string | null;
}

export interface FiscalDiscount {
  kind: 'coupon' | 'promotion' | 'loyalty' | 'other';
  label: string | null;
  amount: number;
}

/**
 * Payload versions (the stored payload of an issued document is NEVER rewritten):
 *  v1  seller (name, legal name, TRN, contact), buyer, lines, discounts, totals, paymentMethod.
 *  v2  + seller.branchCode / activityCode / posSerial / branchAddress (ETA connection), per-line VAT rate +
 *      amount, per-line internal/EGS item code, paymentStatus. Documents issued before v2 render the
 *      missing fields as "not recorded at issue".
 */
const FISCAL_PAYLOAD_VERSION = 2;

export interface SaleDocumentPayload {
  version: 1 | 2;
  orderNumber: string;
  orderDate: string;
  currency: string;
  isTaxInvoice: boolean;
  seller: {
    name: string;
    legalName: string | null;
    trn: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    /** v2, only when the store has an ETA connection. */
    branchCode?: string | null;
    activityCode?: string | null;
    posSerial?: string | null;
    branchAddress?: Record<string, unknown> | null;
  };
  buyer: {
    name: string;
    /** Address lines as printed (Arabic and English renderings). */
    addressAr: string[];
    addressEn: string[];
  };
  lines: FiscalLine[];
  discounts: FiscalDiscount[];
  totals: {
    subtotal: number;
    discount: number;
    shipping: number;
    codFee: number;
    extra: number;
    taxable: number;
    vat: number;
    vatRateBps: number | null;
    taxIncludedInPrice: boolean;
    total: number;
  };
  paymentMethod: string | null;
  /** v2: the order's payment status when the document was issued (unpaid | paid | ...). */
  paymentStatus?: string | null;
}

export interface RefundDocumentPayload {
  version: 1 | 2;
  orderNumber: string;
  currency: string;
  isTaxInvoice: boolean;
  seller: SaleDocumentPayload['seller'];
  buyerName: string;
  original: { number: string; issuedAt: string; total: number; vat: number };
  reason: string | null;
  scope: 'full' | 'partial';
  totals: { net: number; vat: number; total: number; vatRateBps: number | null };
  /** v2: copied from the sale document. */
  paymentMethod?: string | null;
  /**
   * The delivery fee as its own line (REFUND-DELIVERY-FEE-1216), piastres incl. its VAT: `total` is the fee on the order, `refunded`
   * the part this credit gives back, `kept` what the shop kept once every good is credited. Absent = nothing to say about it.
   */
  deliveryFee?: { total: number; refunded: number; kept: number };
}

type SaleOrder = Prisma.OrderGetPayload<{
  include: {
    items: { include: { product: { select: { nameAr: true } } } };
    appliedPromotion: { select: { name: true; nameAr: true } };
    payments: { select: { provider: true; method: true; status: true } };
  };
}>;

/**
 * The lines + totals a sale document prints, built from the frozen order.
 * Invariant (asserted by `assertBalanced`): Σ lines − Σ discounts + VAT (when
 * exclusive) === total. Wallet spend is a payment, not a line.
 */
export function buildSaleLines(order: {
  items: SaleOrder['items'];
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
  appliedPromotion: { name: string; nameAr: string | null } | null;
}): { lines: FiscalLine[]; discounts: FiscalDiscount[] } {
  const lines: FiscalLine[] = groupOrderLinesForDisplay(order.items).map(row => {
    if (row.kind === 'bundle') {
      return {
        kind: 'bundle' as const,
        description: row.name,
        descriptionAr: row.nameAr ?? null,
        quantity: row.quantity,
        unitPrice: null,
        // The component lines' own totals (what the order charged), not the
        // display re-multiplication of the allocated unit price.
        amount: (row.lines as SaleOrder['items']).reduce((n, l) => n + l.total, 0),
      };
    }
    const it = row.item as SaleOrder['items'][number];
    return {
      kind: 'item' as const,
      description: `${it.productName}${it.variantName ? ` · ${it.variantName}` : ''}`,
      descriptionAr: it.product?.nameAr
        ? // RC1: the Arabic line carries the Arabic variant title the order saved (falls back to the canonical one)
          `${it.product.nameAr}${it.variantNameAr || it.variantName ? ` · ${it.variantNameAr || it.variantName}` : ''}`
        : null,
      sku: it.sku ?? null,
      quantity: it.quantity,
      unitPrice: it.price,
      amount: it.total,
      priceLabel: priceLineLabel(it, 'en'),
      priceLabelAr: priceLineLabel(it, 'ar'),
      listPrice: struckListPrice(it),
    };
  });
  if (order.extraAmount > 0) {
    lines.push({
      kind: 'extra',
      description: order.extraAmountNote || 'Additional charge',
      descriptionAr: order.extraAmountNote || 'مبلغ إضافي',
      quantity: 1,
      unitPrice: order.extraAmount,
      amount: order.extraAmount,
    });
  }
  if (order.shipping > 0) {
    lines.push({
      kind: 'shipping',
      description: 'Shipping',
      descriptionAr: 'الشحن',
      quantity: 1,
      unitPrice: order.shipping,
      amount: order.shipping,
    });
  }
  if (order.codFee > 0) {
    lines.push({
      kind: 'cod_fee',
      description: 'Cash on delivery fee',
      descriptionAr: 'رسوم الدفع عند الاستلام',
      quantity: 1,
      unitPrice: order.codFee,
      amount: order.codFee,
    });
  }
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

/** Lines − discounts (+ VAT when exclusive) must equal the order total. */
export function documentBalance(input: {
  lines: FiscalLine[];
  discounts: FiscalDiscount[];
  vat: number;
  taxIncludedInPrice: boolean;
  total: number;
}): number {
  const lineSum = input.lines.reduce((n, l) => n + l.amount, 0);
  const discountSum = input.discounts.reduce((n, d) => n + d.amount, 0);
  const computed = lineSum - discountSum + (input.taxIncludedInPrice ? 0 : input.vat);
  return computed - input.total;
}

/** v2 line identity + VAT (post-discount bases, see `allocateLineVat`). Goods lines use the SKU as the internal code; fee lines have none of their own. */
function withLineTax(
  lines: FiscalLine[],
  tax_: { discount: number; vat: number; vatRateBps: number | null; taxIncludedInPrice: boolean },
  etaItemCode: string | null,
  ids: { storeId: string; orderId: string }
): FiscalLine[] {
  const { shares: tax, fallback } = allocateLineVat(
    lines,
    tax_.discount,
    tax_.vat,
    tax_.vatRateBps,
    tax_.taxIncludedInPrice
  );
  if (!tax) {
    // Never abort the order / refund that is issuing this document: ids only in the log, a p1 alert, and the
    // document is issued WITHOUT per-line VAT (the viewer prints "not recorded at issue").
    logger.error(
      { storeId: ids.storeId, orderId: ids.orderId },
      '[FISCAL] line VAT invariant breached - issuing the document without per-line VAT'
    );
    void sendAlert({
      level: 'p1',
      scope: 'platform',
      source: 'fiscal.line_vat_breach',
      title: 'Fiscal document issued without per-line VAT',
      body: `store ${ids.storeId} order ${ids.orderId}: line VAT split broke its invariant`,
    }).catch(() => undefined);
  } else if (fallback)
    logger.warn(
      { storeId: ids.storeId, orderId: ids.orderId },
      '[FISCAL] line VAT split fell back to proportional (line figures disagree with the order VAT)'
    );
  return lines.map((l, i) => ({
    ...l,
    ...(tax ? { vatRateBps: tax[i].vatRateBps, vatAmount: tax[i].vatAmount } : {}),
    internalCode: l.sku ?? null,
    etaItemType:
      etaItemCode && (l.kind === 'item' || l.kind === 'bundle') ? ('EGS' as const) : null,
    etaItemCode: etaItemCode && (l.kind === 'item' || l.kind === 'bundle') ? etaItemCode : null,
  }));
}

async function allocateSerial(
  tx: Prisma.TransactionClient,
  storeId: string,
  docType: keyof typeof FISCAL_NUMBER_PREFIX
): Promise<number> {
  // One statement: the row lock taken by ON CONFLICT DO UPDATE serialises
  // concurrent issuers of the same series until this transaction ends, and a
  // rollback un-does the bump — no gaps, no duplicates.
  const rows = await tx.$queryRaw<Array<{ last_serial: number }>>`
    INSERT INTO public.fiscal_document_counters (store_id, doc_type, last_serial, updated_at)
    VALUES (${storeId}, ${docType}::"FiscalDocType", 1, now())
    ON CONFLICT (store_id, doc_type)
    DO UPDATE SET last_serial = public.fiscal_document_counters.last_serial + 1, updated_at = now()
    RETURNING last_serial`;
  const serial = Number(rows[0]?.last_serial);
  if (!Number.isSafeInteger(serial) || serial < 1) {
    throw new AppError(500, 'FISCAL_SERIAL_FAILED', 'Could not allocate a document number');
  }
  return serial;
}

const SALE_TYPES = ['tax_invoice', 'receipt'] as const;
const REFUND_TYPES = ['credit_note', 'refund_receipt'] as const;

function sellerOf(
  store: {
    name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
  },
  order: { sellerTaxRegistrationNumber: string | null; sellerTaxLegalName: string | null }
): SaleDocumentPayload['seller'] {
  return {
    name: store.name,
    legalName: order.sellerTaxLegalName,
    trn: order.sellerTaxRegistrationNumber,
    address: store.address,
    phone: store.phone,
    email: store.email,
  };
}

function buyerName(order: { shippingAddress: unknown; billingAddress: unknown }): string {
  const b = (order.billingAddress ?? order.shippingAddress ?? {}) as Record<string, unknown>;
  const s = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const first = (typeof b.firstName === 'string' && b.firstName) || (s.firstName as string) || '';
  const last = (typeof b.lastName === 'string' && b.lastName) || (s.lastName as string) || '';
  return `${first} ${last}`.trim();
}

/** One COD order's receipt outcome at collection: `pending` = the cash is recorded as collected but no receipt was issued. */
export interface CodReceiptOutcome {
  orderId: string;
  orderNumber: string;
  status: 'issued' | 'pending';
  number?: string;
  error?: string;
}

/**
 * What a sale document prints as the payment (WORDS-HAND-PAID-1222): the provider, or for a payment recorded by hand, stored
 * under `cod`, the way the money really came in. Twin of `loadSaleOrder` in packages/repo/src/do/fiscal.ts.
 */
function documentPaymentMethod(p?: { provider: string; method: string | null }): string | null {
  if (p?.provider === 'cod' && (p.method === 'cash' || p.method === 'bank_transfer'))
    return p.method;
  return p?.provider ?? null;
}

export class FiscalDocumentService {
  /**
   * COD-RECEIPT-NUMBER-AT-PAYMENT-1 / COD-RECEIPT-ATOMIC-1: the cash of a cash-on-delivery order was just collected, so its
   * receipt's gapless serial is allocated now, INSIDE the transaction that recorded the collection: `withStore` reuses the
   * request's tenant transaction when one is open for this store (and opens exactly one otherwise), so the payment flip and the
   * serial commit or roll back together, and the real guard (`paymentStatus === 'paid'`) reads the real, flipped state.
   * Idempotent per order and safe under concurrency: the order row is locked first, so two couriers marking the same order paid
   * at once serialise here and the second one finds the first one's document (one serial, never two).
   */
  static async issueOnCodPayment(storeId: string, orderId: string) {
    return withStore(storeId, async tx => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} AND store_id = ${storeId} FOR UPDATE`;
      return FiscalDocumentService.issueSaleDocument(tx, storeId, orderId, { cod: true });
    });
  }

  /**
   * The same issue for a batch caller that must never lose a cash fact to a receipt problem (bulk mark-paid): the receipt runs
   * in its OWN savepoint, so a failure rolls back only that receipt (no serial burnt) and is returned as `pending`, never
   * thrown. A `pending` order is exactly "paid COD order with no sale document", which a re-run of bulk mark-paid completes.
   */
  static async issueOnCodPaymentTolerant(
    storeId: string,
    orderId: string,
    orderNumber: string
  ): Promise<CodReceiptOutcome> {
    try {
      const doc = await withSavepoint(() =>
        FiscalDocumentService.issueOnCodPayment(storeId, orderId)
      );
      if (!doc) return { orderId, orderNumber, status: 'pending', error: 'receipt not yet due' };
      return { orderId, orderNumber, status: 'issued', number: doc.number ?? undefined };
    } catch (err) {
      logger.error(
        { err, storeId, orderId },
        '[FISCAL] COD receipt not issued; order left pending'
      );
      return {
        orderId,
        orderNumber,
        status: 'pending',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * A COD order was refunded while its sale document was still pending and the document could not be issued at refund time:
   * the order is now refunded (repairs skip it), so say so loudly. Ids only, no buyer data. Best effort, never throws.
   */
  static async alertRefundWithoutDocument(
    storeId: string,
    x: { orderId: string; error: string }
  ): Promise<void> {
    await sendAlert({
      level: 'p1',
      scope: 'store',
      store: { id: storeId, name: storeId },
      source: 'cod.receipt.refund_without_document',
      title: 'Refunded cash-on-delivery order has no sale or refund document',
      body: `Order ${x.orderId} was refunded while its receipt was still pending and the receipt could not be issued (${x.error}). It has neither a sale nor a refund document; the daily count keeps reporting it.`,
      context: { storeId, orderId: x.orderId },
    }).catch(() => undefined);
  }

  /** Page an operator about COD orders recorded as paid that hold no receipt number (best effort, never throws). */
  static async alertCodReceiptsPending(
    storeId: string,
    pending: CodReceiptOutcome[]
  ): Promise<void> {
    if (pending.length === 0) return;
    await sendAlert({
      level: 'p1',
      scope: 'store',
      store: { id: storeId, name: storeId },
      source: 'cod.receipt.pending',
      title: 'Collected cash-on-delivery orders have no receipt number',
      body:
        `${pending.length} COD order(s) are recorded as paid but have no receipt number yet (first error: ` +
        `${pending[0]?.error ?? 'unknown'}). Sending them to bulk mark-paid again completes the receipts (single mark-paid refuses an order that is already paid).`,
      context: { storeId, orders: pending.slice(0, 20).map(o => o.orderNumber) },
    }).catch(() => undefined);
  }

  /**
   * Issue the sale document (tax invoice or receipt) for an order, inside the
   * caller's transaction. Idempotent: an order already holding a sale document
   * gets that one back. Throws (rolling the order back) if the document would
   * not balance — an invoice whose lines do not add up is never issued.
   */
  static async issueSaleDocument(
    tx: Prisma.TransactionClient,
    storeId: string,
    orderId: string,
    /** `cod`: the order is cash on delivery (its payment row may not exist yet at placement). */
    opts: { cod?: boolean } = {}
  ) {
    const existing = await tx.fiscalDocument.findFirst({
      where: { storeId, orderId, docType: { in: [...SALE_TYPES] } },
    });
    if (existing) return existing;

    const order = (await tx.order.findFirst({
      where: { id: orderId, storeId },
      include: {
        items: { include: { product: { select: { nameAr: true } } } },
        appliedPromotion: { select: { name: true, nameAr: true } },
        payments: {
          select: { provider: true, method: true, status: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    })) as SaleOrder | null;
    if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: { name: true, address: true, phone: true, email: true },
    });
    if (!store) throw new AppError(404, 'NOT_FOUND', 'Store not found');

    // etaConnection lives on the store's own database (a Durable Object for moved stores), so it is read through
    // storeDb, not this transaction. It is configuration, not money: nothing here needs it atomic with the sale.
    // A failed read never aborts the issue (rule 19, the same rule as withLineTax): the document is issued without the v2 ETA
    // seller fields ("not recorded at issue"), the store id only is logged.
    let eta: {
      branchCode: string | null;
      activityCode: string | null;
      posSerial: string | null;
      defaultItemCode: string | null;
      address: unknown;
    } | null = null;
    try {
      eta = await (
        await storeDb(storeId)
      ).etaConnection.findFirst({
        where: { storeId },
        select: {
          branchCode: true,
          activityCode: true,
          posSerial: true,
          defaultItemCode: true,
          address: true,
        },
      });
    } catch (err) {
      logger.warn(
        { storeId, orderId, code: (err as { code?: string } | null)?.code },
        '[FISCAL] ETA connection unreadable; sale document issued without the ETA seller fields'
      );
    }
    const isTaxInvoice = !!order.sellerTaxRegistrationNumber;
    const docType = isTaxInvoice ? 'tax_invoice' : 'receipt';
    const { lines: baseLines, discounts } = buildSaleLines(order);
    const lines = withLineTax(
      baseLines,
      {
        discount: order.discount,
        vat: order.tax,
        vatRateBps: order.taxRateBps,
        taxIncludedInPrice: order.taxIncludedInPrice,
      },
      eta?.defaultItemCode ?? null,
      { storeId, orderId }
    );
    const off = documentBalance({
      lines,
      discounts,
      vat: order.tax,
      taxIncludedInPrice: order.taxIncludedInPrice,
      total: order.total,
    });
    // The balance is checked BEFORE the cash-on-delivery deferral below: an order whose total does not match its lines is
    // refused at PLACEMENT exactly as before, so it can never reach the collection step with a document that cannot issue.
    if (off !== 0) {
      logger.error(
        { storeId, orderId, off, total: order.total },
        '[FISCAL] sale document does not balance — refusing to issue'
      );
      throw new AppError(
        500,
        'INVOICE_UNBALANCED',
        'The order total does not match its lines; the invoice was not issued'
      );
    }
    // Ruling COD-RECEIPT-NUMBER-AT-PAYMENT-1: a receipt says money was received. An unpaid cash-on-delivery order gets NO
    // receipt number at placement (its order number is its confirmation number); the RCT- serial is allocated when the cash is
    // collected (the settle paths call this again, idempotently). A tax invoice is a tax document, not proof of payment: it
    // still issues at placement. The guard reads the order's REAL payment state: the collecting caller flips it in the same
    // transaction first (COD-RECEIPT-ATOMIC-1), so nothing here is forced.
    // ANY cod payment row marks the order cash-on-delivery (a failed online attempt before the COD row does not hide it)
    const isCod = opts.cod === true || order.payments.some(p => p.provider === 'cod');
    if (!isTaxInvoice && isCod && order.paymentStatus !== 'paid') return null;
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
    const issuedAt = new Date();
    const serial = await allocateSerial(tx, storeId, docType);
    const shipping = order.shippingAddress as Record<string, unknown> | null;
    const payload: SaleDocumentPayload = {
      version: FISCAL_PAYLOAD_VERSION,
      orderNumber: order.orderNumber,
      orderDate: order.createdAt.toISOString(),
      currency: order.currency,
      isTaxInvoice,
      seller: {
        ...sellerOf(store, order),
        ...(eta
          ? {
              branchCode: eta.branchCode,
              activityCode: eta.activityCode,
              posSerial: eta.posSerial,
              branchAddress: (eta.address ?? null) as Record<string, unknown> | null,
            }
          : {}),
      },
      // PDPL minimisation (ruling MONEYB-4): a tax invoice must name the buyer
      // and address (UTPL Art. 37); a plain consumer receipt does not, so its
      // archived copy carries no buyer data at all.
      buyer: isTaxInvoice
        ? {
            name: buyerName(order),
            addressAr: orderAddressLines(shipping, 'ar'),
            addressEn: orderAddressLines(shipping, 'en'),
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
      // the payment that actually settled the order (a completed one), else the first row (see the Durable Object twin)
      paymentMethod: documentPaymentMethod(
        order.payments.find(p => p.status === 'completed') ?? order.payments[0]
      ),
      paymentStatus: order.paymentStatus,
    };
    return tx.fiscalDocument.create({
      data: {
        storeId,
        orderId,
        docType,
        serial,
        number: fiscalNumber(docType, serial),
        issuedAt,
        currency: order.currency,
        netAmount: taxable,
        vatAmount: order.tax,
        totalAmount: order.total,
        vatRateBps: order.taxRateBps,
        sellerTrn: order.sellerTaxRegistrationNumber,
        payload: payload as unknown as Prisma.InputJsonValue,
        retainUntil: retainUntil(issuedAt),
      },
    });
  }

  /** The order's sale document, if one was issued (legacy orders have none). */
  static async saleDocumentFor(storeId: string, orderId: string) {
    return (await storeDb(storeId)).fiscalDocument.findFirst({
      where: { storeId, orderId, docType: { in: [...SALE_TYPES] } },
    });
  }

  /** Every document of an order (sale first, then refunds in issue order). */
  static async documentsForOrder(storeId: string, orderId: string) {
    return (await storeDb(storeId)).fiscalDocument.findMany({
      where: { storeId, orderId },
      orderBy: [{ issuedAt: 'asc' }, { serial: 'asc' }],
      select: {
        id: true,
        docType: true,
        number: true,
        status: true,
        issuedAt: true,
        cancelledAt: true,
        originalNumber: true,
        netAmount: true,
        vatAmount: true,
        totalAmount: true,
        currency: true,
      },
    });
  }

  /**
   * Cancel the sale document of an order that never took money. Keeps the
   * number and the document (Art. 37). No-op when there is none or it is
   * already cancelled.
   */
  static async cancelSaleDocument(tx: Prisma.TransactionClient, storeId: string, orderId: string) {
    const doc = await tx.fiscalDocument.findFirst({
      where: { storeId, orderId, docType: { in: [...SALE_TYPES] } },
      select: { id: true, status: true },
    });
    if (!doc || doc.status === 'cancelled') return null;
    return tx.fiscalDocument.update({
      where: { id: doc.id, storeId },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
  }

  /**
   * Issue the credit note (tax invoice) or refund receipt (receipt) for a
   * refund, inside the caller's transaction. `refundRef` is the idempotency
   * key of the refund event (a Return id, `refund:<providerRefundId>`, or
   * `order:<id>:full`): the same refund never gets two documents. The amount is
   * capped at what is still un-credited on the sale document, and its VAT is
   * the sale document's VAT share of that amount.
   *
   * Returns null when there is no sale document (legacy order) or nothing is
   * left to credit.
   */
  static async issueRefundDocument(
    tx: Prisma.TransactionClient,
    storeId: string,
    orderId: string,
    input: { refundRef: string; amount: number | 'remaining'; reason?: string | null }
  ) {
    const dup = await tx.fiscalDocument.findFirst({
      where: { storeId, refundRef: input.refundRef },
    });
    if (dup) return dup;
    const sale = await tx.fiscalDocument.findFirst({
      where: { storeId, orderId, docType: { in: [...SALE_TYPES] } },
    });
    if (!sale) return null;
    const prior = await tx.fiscalDocument.findMany({
      where: { storeId, orderId, docType: { in: [...REFUND_TYPES] } },
      select: { totalAmount: true, vatAmount: true },
    });
    const creditedTotal = prior.reduce((n, d) => n + d.totalAmount, 0);
    const creditedVat = prior.reduce((n, d) => n + d.vatAmount, 0);
    const remaining = Math.max(0, sale.totalAmount - creditedTotal);
    const requested = input.amount === 'remaining' ? remaining : Math.max(0, input.amount);
    const total = Math.min(requested, remaining);
    if (total <= 0) return null;
    // The VAT inside this refund = the sale's VAT share of it; the last credit
    // takes exactly what is left so the notes sum to the invoice's VAT.
    const vat =
      total === remaining
        ? Math.max(0, sale.vatAmount - creditedVat)
        : sale.totalAmount > 0
          ? Math.min(
              Math.max(0, sale.vatAmount - creditedVat),
              mulDivRound(total, sale.vatAmount, sale.totalAmount)
            )
          : 0;
    const salePayload = sale.payload as unknown as SaleDocumentPayload;
    const docType = sale.docType === 'tax_invoice' ? 'credit_note' : 'refund_receipt';
    const serial = await allocateSerial(tx, storeId, docType);
    const issuedAt = new Date();
    const payload: RefundDocumentPayload = {
      version: FISCAL_PAYLOAD_VERSION,
      orderNumber: salePayload.orderNumber,
      currency: sale.currency,
      isTaxInvoice: sale.docType === 'tax_invoice',
      seller: salePayload.seller,
      buyerName: salePayload.buyer?.name ?? '',
      original: {
        number: sale.number!,
        issuedAt: sale.issuedAt.toISOString(),
        total: sale.totalAmount,
        vat: sale.vatAmount,
      },
      reason: input.reason ?? null,
      scope: total === sale.totalAmount ? 'full' : 'partial',
      totals: { net: total - vat, vat, total, vatRateBps: sale.vatRateBps },
      paymentMethod: salePayload.paymentMethod ?? null,
    };
    return tx.fiscalDocument.create({
      data: {
        storeId,
        orderId,
        docType,
        serial,
        number: fiscalNumber(docType, serial),
        issuedAt,
        originalDocumentId: sale.id,
        originalNumber: sale.number,
        originalIssuedAt: sale.issuedAt,
        currency: sale.currency,
        netAmount: total - vat,
        vatAmount: vat,
        totalAmount: total,
        vatRateBps: sale.vatRateBps,
        sellerTrn: sale.sellerTrn,
        payload: payload as unknown as Prisma.InputJsonValue,
        refundRef: input.refundRef,
        retainUntil: retainUntil(issuedAt),
      },
    });
  }

  /** Paged list for the merchant's Invoices page (keyset, filters and enrichment in `fiscal-document-list.ts`). */
  static async list(storeId: string, opts: FiscalListFilters = {}) {
    return listFiscalDocuments(storeId, opts);
  }

  static async getById(storeId: string, id: string) {
    const doc = await (await storeDb(storeId)).fiscalDocument.findFirst({ where: { id, storeId } });
    if (!doc) throw new AppError(404, 'NOT_FOUND', 'Document not found');
    return doc;
  }
}
