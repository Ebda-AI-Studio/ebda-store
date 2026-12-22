/**
 * Arabic display of a journal memo. The stored memo is audit data and is never rewritten: this maps the memos the
 * ledger itself writes (a fixed set of English templates) to a catalogue key under `finance.journal.memoKnown`, and
 * anything else (a manual entry, a custom reversal reason) falls back to the stored text unchanged.
 */
interface MemoParts {
  memo: string | null;
  memoAr?: string | null;
  /** Journal entry source: 'manual' is a person's own memo, every other source is written by the ledger itself. */
  source?: string;
}

interface KnownMemo {
  key: string;
  values?: Record<string, string>;
}

const TEMPLATES: Array<[RegExp, string, string?]> = [
  [/^(?:order )?refund(?:ed)?(?: applied)?$/i, 'refundApplied'],
  [/^Reversal of (.+)$/, 'reversalOf', 'ref'],
  [/^Sale — Order (.+)$/, 'sale', 'ref'],
  [/^COGS — Order (.+)$/, 'cogs', 'ref'],
  [/^Expense — (.+)$/, 'expense', 'ref'],
  [/^PO receive — (.+)$/, 'poReceive', 'ref'],
  [/^Stock adjustment — (.+)$/, 'stockAdjustment', 'ref'],
  [/^Opening balance — inventory carried forward$/, 'openingBalance'],
];

// The texts of single journal lines. `ref` is every captured part of the stored text: a number, a name, a quantity.
const LINE_TEMPLATES: Array<[RegExp, string]> = [
  [/^Order (.+) payment$/, 'linePayment'],
  [/^Order (.+) paid from customer wallet$/, 'linePaidWallet'],
  [/^Order (.+) paid with store credit$/, 'linePaidCredit'],
  [/^Sales revenue \(net of discount\)$/, 'lineSales'],
  [/^Sales revenue \(net of discount — coupon (.+)\)$/, 'lineSalesCoupon'],
  [/^Sales revenue \(net of discount — promotion (.+)\)$/, 'lineSalesPromotion'],
  [/^Tax collected$/, 'lineTax'],
  [/^Shipping fee$/, 'lineShipping'],
  [/^Cash on delivery fee$/, 'lineCodFee'],
  [/^COGS — (.+)$/, 'lineCogs'],
  [/^Inventory out — (.+)$/, 'lineInventoryOut'],
  [/^Inventory back — (.+)$/, 'lineInventoryBack'],
  [/^COGS reversed — (.+)$/, 'lineCogsReversed'],
  [/^COGS reversed \(all items returned\)$/, 'lineCogsReversedAll'],
  [/^Order (.+) partial refund$/, 'linePartialRefund'],
  // before the full-refund ones, which would take "partial" as part of the order number
  [/^Order (.+) partial refund to customer wallet$/, 'linePartialRefundWallet'],
  [/^Order (.+) partial refund as store credit$/, 'linePartialRefundCredit'],
  [/^Order (.+) refund to customer wallet$/, 'lineRefundWallet'],
  [/^Order (.+) refund as store credit$/, 'lineRefundCredit'],
  [/^Order (\S+) refund(?: (\S+))?$/, 'lineRefund'],
  [/^Sales return \(net of pro-rata discount\)$/, 'lineReturnNet'],
  [/^Sales return$/, 'lineReturn'],
  [/^Tax reversed \(pro-rata\)$/, 'lineTaxReversed'],
  [/^Shipping income reversed$/, 'lineShippingReversed'],
  [/^COD fee income reversed$/, 'lineCodFeeReversed'],
  [/^Revenue refunded \(no goods returned\)$/, 'lineRevenueRefunded'],
  [/^Returned goods not put back on the shelf$/, 'lineNotRestocked'],
  [/^sale restored$/, 'lineSaleRestored'],
  [/^Refunded another way than the order was paid$/, 'lineRefundedOtherWay'],
  [/^Refunded as store credit, not in cash$/, 'lineRefundedAsCredit'],
  [/^Courier receipt applied to the delivered COD order$/, 'lineCourierApplied'],
  [/^COD cash received through the courier statement$/, 'lineCourierReceived'],
  [/^COD remittance \((.+)\) paid to bank$/, 'lineRemittanceBank'],
  [/^Courier fee \((.+)\)$/, 'lineCourierFee'],
  [/^COD cash remitted by (.+)$/, 'lineRemitted'],
  [/^Remitted by (.+), no open COD receivable to clear yet$/, 'lineRemittedEarly'],
  [/^Owed to (.+): its fees exceed what it collected in this statement$/, 'lineCourierOwed'],
  [/^Payout received(?: (\(.+\)))?$/, 'linePayoutReceived'],
  [/^Payout fee(?: (\(.+\)))?$/, 'linePayoutFee'],
  [/^Payout settled(?: (\(.+\)))?$/, 'linePayoutSettled'],
  [/^Input VAT — (.+)$/, 'lineInputVat'],
  [/^Paid — (.+)$/, 'linePaid'],
  [/^Opening inventory value \((\d+) SKUs\)$/, 'lineOpeningValue'],
  [/^Equity contra-entry for opening inventory$/, 'lineOpeningContra'],
  [/^Inventory in \(PO (.+)\)$/, 'lineInventoryIn'],
  [/^AP — supplier$/, 'lineSupplier'],
  [/^Deferred COGS \(backorder (.+)\)$/, 'lineDeferredCogs'],
  [/^Inventory out \(deferred\)$/, 'lineInventoryOutDeferred'],
  [/^COGS variance \(actual > estimate\)$/, 'lineVarianceAbove'],
  [/^COGS variance \(actual < estimate\)$/, 'lineVarianceBelow'],
  [/^Variance contra-inventory$/, 'lineVarianceContra'],
  [/^Inventory up — (.+)$/, 'lineStockUp'],
  [/^Inventory down — (.+)$/, 'lineStockDown'],
  [/^cycle_count — (.+)$/, 'lineCycleCount'],
  [/^damage — (.+)$/, 'lineDamage'],
  [/^theft — (.+)$/, 'lineTheft'],
  [/^loss — (.+)$/, 'lineLoss'],
  [/^write_off — (.+)$/, 'lineWriteOff'],
  [/^found — (.+)$/, 'lineFound'],
  [/^return_to_supplier — (.+)$/, 'lineToSupplier'],
];

function knownMemo(memo: string | null | undefined): KnownMemo | null {
  const text = (memo ?? '').trim();
  for (const [re, key, param] of TEMPLATES) {
    const m = re.exec(text);
    if (m) return param ? { key, values: { [param]: m[1] ?? '' } } : { key };
  }
  return null;
}

/** The catalogue keys (under `finance.journal.memoKnown`) this module can ask for. */
// pq-allow(unused-export): read by tests/unit/admin-dynamic-i18n-keys.test.ts, which proves every key exists in ar + en
export const MEMO_KNOWN_KEYS = [
  ...TEMPLATES.map(([, key]) => key),
  ...LINE_TEMPLATES.map(([, key]) => key),
];

/** A journal line's text in the given locale, by the same rule as the entry's memo below. The stored text never changes. */
export function lineMemoForLocale(
  line: { lineMemo: string | null; lineMemoAr?: string | null },
  locale: string,
  t: (key: string, values?: Record<string, string>) => string,
  source?: string
): string | null {
  const { lineMemo, lineMemoAr } = line;
  if (locale !== 'ar') return lineMemo;
  if (lineMemoAr && HAS_ARABIC.test(lineMemoAr)) return lineMemoAr;
  if (!source || source === 'manual') return lineMemo;
  for (const [re, key] of LINE_TEMPLATES) {
    const m = re.exec((lineMemo ?? '').trim());
    if (m) return t(`memoKnown.${key}`, { ref: m.slice(1).filter(Boolean).join(' ') }).trim();
  }
  return memoForLocale({ memo: lineMemo, source }, locale, t);
}

const HAS_ARABIC = /[؀-ۿ]/;

/**
 * What to show for an entry in the given locale. English: the stored memo. Arabic: the stored Arabic memo when it really is
 * Arabic, else the catalogue translation of a ledger template, else the stored memo.
 */
export function memoForLocale(
  e: MemoParts,
  locale: string,
  t: (key: string, values?: Record<string, string>) => string
): string | null {
  if (locale !== 'ar') return e.memo;
  if (e.memoAr && HAS_ARABIC.test(e.memoAr)) return e.memoAr;
  // only a ledger-written memo is mapped; a merchant's manual entry that happens to equal a template shows as stored
  const known = e.source && e.source !== 'manual' ? knownMemo(e.memo) : null;
  if (known) return t(`memoKnown.${known.key}`, known.values);
  return e.memo ?? e.memoAr ?? null;
}

const SOURCES = new Set([
  'order',
  'refund',
  'purchase_order',
  'expense',
  'stock_adjustment',
  'manual',
  'period_close',
  'opening_balance',
  'gateway_payout',
  'cod_remittance',
  'bank_import',
]);

/** Catalogue key (under `finance.journal`) for a journal entry source, or null for an unknown value. */
export function journalSourceKey(source: string): string | null {
  return SOURCES.has(source) ? `sourceLabel.${source}` : null;
}
