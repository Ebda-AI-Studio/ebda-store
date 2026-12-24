import { runKeyed, ensureKeyedSchema } from './keyed-op';
import {
  awardBonusPoints,
  awardReviewBonus,
  earnPointsFromPurchase,
  getCustomerPoints,
  getLoyaltyStats,
  getTransactionHistory,
  importLedgerRows,
  importState,
  markImported,
  initializeCustomerPoints,
  listMembers,
  loyaltyStoreConfig,
  expirePoints,
  awardBirthdays,
  listStoreTransactions,
  reverseEarnedPointsFromOrder,
  reverseRedeemedPointsFromOrder,
} from './loyalty';
import { placeOrder, quoteOrder, type CheckoutInput } from './checkout';
import { cancelOrder, refundOrder, holdRefundFee, releaseRefundFee } from './refund';
import { takeMoneyAlerts } from './refundable';
import {
  applyPaymentEventSync,
  beginRefund,
  completeRefund,
  confirmInstapay,
  createPayment,
  expireInstapay,
  heldPaymentListOp,
  initiateInstapay,
  markRefundIndeterminate,
  matchRefundToClaim,
  recordInstapayRefund,
  recordManualRefund,
  releaseRefund,
  type ConfirmedTransaction,
  type PaymentWebhookInput,
} from './payments';
import { cancelSaleDocument, issueRefundDocument } from './fiscal';
import { changeOrderStatus } from './order-status';
import { correctRefundExcess } from './refund-correction';
import {
  countStaleMissingSaleJournals,
  postOrderSaleJournal,
  postRefundJournal,
  countRefundJournalExcess,
  countRefundJournalMissing,
  countRefundLoyaltyMissing,
  countStoreCreditJournalMissing,
  repairMissingSaleJournals,
} from './ledger';
import { applyWalletEntry, type WalletEntryType } from './refund';
import {
  applyGoldRates,
  decidePendingGoldRate,
  repriceGoldProduct,
  updateGoldSettings,
  type ApplyRatesInput,
  type GoldSettingsInput,
} from './gold-rates';
import {
  bulkSwitchGoldMode,
  createGoldVariant,
  type NewVariant,
  setGoldProductPricing,
  type ProductPricingInput,
  type VariantPricingInput,
} from './gold-pricing';
import { placeAdminOrder, type AdminOrderInput } from './admin-order';
import { searchOrderIds } from './order-search';
import { searchProductIdSet } from './search';
import {
  ERASURE_LEDGER_DDL,
  eraseShopper,
  finalizeErasure,
  type EraseShopperInput,
} from './erase-shopper';
import { matchingCustomers } from './search-customers';
import {
  backorderBooksWait,
  claimReturn,
  createReturn,
  finishReturn,
  postAmountOnlyRefundJournal,
  postPartialReturnJournal,
  quoteOrderRefund,
  returnFigures,
  returnMoney,
  releaseReturn,
  setReturnStatus,
  cancelReturn,
  setReturnTracking,
} from './returns';
import {
  INSTAPAY_RECEIPT_DDL,
  createReceipt,
  getReceipt,
  listReceipts,
  markImageDeleted,
  proofState,
  recordExtraction,
  rejectReceipt,
  submitReceipt,
  sweepRetention,
  type SubmitFields,
} from './instapay-receipts';
import {
  importProductsBatch,
  importVariantsForProduct,
  type ImportRowPlan,
  type ImportVariantRow,
} from './catalog-import';
import { ensureBarcode, generateMissingBarcodes } from './barcode';
import { runDoMetric } from './do-metrics';
import {
  analyticsCashflowOp,
  analyticsCustomersOp,
  analyticsItemsOp,
  analyticsLowStockOp,
  analyticsNetRevenueDaysOp,
  analyticsNetRevenueOp,
  analyticsOrdersByOp,
  analyticsPeriodOp,
  analyticsProductDaysOp,
  analyticsBuyerIdentitiesOp,
  taxReportLinesOp,
  analyticsSalesOp,
  analyticsStockOp,
} from './analytics-reads';
import {
  analyticsImportFinishOp,
  analyticsImportResetOp,
  analyticsImportOp,
  analyticsImportStatusOp,
  qrScanRecordOp,
  searchInsightsOp,
  searchLogPurgeOp,
  searchLogRecordOp,
  viewRecordOp,
} from './analytics-ops';
import {
  expenseDraftOp,
  expenseTransitionOp,
  lastPaidSalesOp,
  orderAnonymizeOp,
  orderStampOp,
  codMarkPaidOp,
  codReceiptRepairOp,
  codReceiptPendingOp,
  codReceiptPendingListOp,
  codReceiptStaleCountOp,
  r2ReferencesOp,
  usageCountsOp,
  vectorCommitOp,
  vectorPlanOp,
  vectorStaleOp,
  vectorStatusOp,
  vectorVisibleOp,
  webhookEndpointCreateOp,
} from './job-ops-b';
import {
  abandonStampOp,
  accountTotalsOp,
  ciOrderStampOp,
  periodGlCreditsOp,
  recordPaymentEventOp,
  reorderExpireOp,
  reorderUpsertOp,
  orderNotifyClaimOp,
  statusFanoutClaimOp,
  statusFanoutCompleteOp,
  markerClaimOp,
  markerReleaseOp,
  refundNotifyClaimOp,
  refundNotifyReleaseOp,
  reversalClaimOp,
  affiliateCommissionOp,
  affiliateReverseOp,
  affiliatePayoutOp,
  trialBalanceOp,
} from './job-ops';
import { refundOverchargeSweepOp } from './refund-reconcile';
import { booksReport, confirmBooksAlerts, setBooksPlan, setBooksSwitch } from './books-outbox';
import {
  journalExpenseOp,
  journalPoReceiveOp,
  journalRepostMissingOp,
  journalStockAdjustmentOp,
} from './books-journals';
import {
  bankLedgerSideOp,
  journalManualOp,
  journalReverseManualOp,
  stockValueOp,
  taxInputTotalOp,
} from './finance-ops';
import { backorderCancelOp } from './backorder-cancel';
import { backorderPaybacks, recordBackorderPayback } from './backorder-payback';
import { MoneyError, type SyncSql } from './sync-sql';

/**
 * Money operations on the StoreDO (INFRA-CF-1 PR D2b, Ruling CF-MONEY-1; plan section 4 row-lock inventory).
 *
 * The same shape as the stock operations (CF-STOCK-1): ONE named operation = ONE `transactionSync` section (the Durable
 * Object's single thread replaces the Postgres `FOR UPDATE`), an optional idempotency key stored as a marker row INSIDE
 * that section (`_money_ops`), a refusal is an answer. The engine functions (`do/loyalty.ts` ...) already carry the money
 * rules and their own in-data idempotency (unique ledger rows); this registry is the ONLY door to them from outside the DO.
 *
 * EXTERNAL MONEY FACTS ARE RECORDED, NEVER REJECTED (memory feedback-never-reject-an-external-money-fact): an operation
 * here applies a fact the platform already decided (an order delivered, a refund settled). Where the Postgres service
 * floors or clamps a figure (a reversal cannot take a customer below zero points) the operation clamps the same way and
 * still records the row; it never refuses the fact.
 */
export type MoneyOpName =
  | 'loyaltyEarn'
  | 'loyaltyReverseEarned'
  | 'loyaltyReverseRedeemed'
  | 'loyaltyAward'
  | 'loyaltyInit'
  | 'loyaltyReviewBonus'
  | 'loyaltyCustomerPoints'
  | 'loyaltyExpire'
  | 'loyaltyBirthdays'
  | 'loyaltyHistory'
  | 'loyaltyMembers'
  | 'loyaltyStats'
  | 'loyaltyStoreTransactions'
  | 'loyaltyImport'
  | 'loyaltyImportState'
  | 'loyaltyMarkImported'
  | 'createOrder'
  | 'confirmPayment'
  | 'cancel'
  | 'expireHold'
  | 'instapayInitiate'
  | 'paymentIndexCheck'
  | 'paymentCreate'
  | 'paymentWebhook'
  | 'heldPaymentList'
  | 'refundBegin'
  | 'refundComplete'
  | 'refundRelease'
  | 'refundMatchClaim'
  | 'instapayRefundRecord'
  | 'manualRefundRecord'
  | 'refundIndeterminate'
  | 'refundBook'
  | 'refundFeeHold'
  | 'refundFeeRelease'
  | 'journalSale'
  | 'journalRefund'
  | 'journalRepairSales'
  | 'booksSelfCorrect'
  | 'booksPlan'
  | 'booksAlertsSent'
  | 'journalCorrectExcess'
  | 'journalStaleCount'
  | 'goldApplyRates'
  | 'goldDecidePending'
  | 'goldUpdateSettings'
  | 'goldRepriceProduct'
  | 'goldSetProductPricing'
  | 'goldBulkSwitchMode'
  | 'goldCreateVariant'
  | 'fanoutDisarm'
  | 'paymentEventRecord'
  | 'abandonStamp'
  | 'codMarkPaid'
  | 'codReceiptRepair'
  | 'codReceiptPending'
  | 'codReceiptPendingList'
  | 'codReceiptStaleCount'
  | 'trialBalance'
  | 'refundOverchargeSweep'
  | 'periodGlCredits'
  | 'accountTotals'
  | 'ciOrderStamp'
  | 'orderNotifyClaim'
  | 'statusFanoutClaim'
  | 'statusFanoutComplete'
  | 'markerClaim'
  | 'markerRelease'
  | 'refundNotifyClaim'
  | 'refundNotifyRelease'
  | 'reversalClaim'
  | 'affiliateCommission'
  | 'affiliateReverse'
  | 'affiliatePayout'
  | 'journalExpense'
  | 'journalStockAdjustment'
  | 'journalPoReceive'
  | 'journalRepostMissing'
  | 'journalManual'
  | 'journalReverseManual'
  | 'taxInputTotal'
  | 'backorderCancel'
  | 'backorderPaybacks'
  | 'backorderPaidBack'
  | 'bankLedgerSide'
  | 'stockValue'
  | 'reorderExpire'
  | 'reorderUpsert'
  | 'orderStatus'
  | 'quoteOrder'
  | 'fiscalRefund'
  | 'fiscalCancelSale'
  | 'searchOrders'
  | 'searchProducts'
  | 'eraseShopper'
  | 'finalizeErasure'
  | 'searchCustomers'
  | 'createAdminOrder'
  | 'recoveryCoupon'
  | 'returnCreate'
  | 'returnStatus'
  | 'returnCancel'
  | 'returnTracking'
  | 'returnClaim'
  | 'returnFinish'
  | 'returnRelease'
  | 'journalPartialReturn'
  | 'journalAmountOnlyRefund'
  | 'walletEntry'
  | 'receiptCreate'
  | 'receiptExtraction'
  | 'receiptGet'
  | 'receiptList'
  | 'receiptProof'
  | 'receiptSubmit'
  | 'receiptReject'
  | 'receiptImageDeleted'
  | 'receiptSweep'
  | 'importBatch'
  | 'importVariants'
  | 'barcodeFill'
  | 'barcodeEnsure'
  | 'orderStamp'
  | 'orderAnonymize'
  | 'lastPaidSales'
  | 'usageCounts'
  | 'expenseDraft'
  | 'r2References'
  | 'webhookEndpointCreate'
  | 'vectorPlan'
  | 'vectorCommit'
  | 'vectorStale'
  | 'vectorStatus'
  | 'vectorVisible'
  | 'expenseTransition'
  | 'searchLogRecord'
  | 'searchLogPurge'
  | 'searchInsights'
  | 'qrScanRecord'
  | 'viewRecord'
  | 'analyticsImportStatus'
  | 'analyticsImport'
  | 'analyticsImportFinish'
  | 'analyticsPeriod'
  | 'analyticsNetRevenue'
  | 'analyticsRefundQuote'
  | 'booksRefundNotBooked'
  | 'analyticsReturnFigures'
  | 'analyticsReturnMoney'
  | 'analyticsNetRevenueDays'
  | 'analyticsProductDays'
  | 'analyticsSales'
  | 'analyticsItems'
  | 'analyticsOrdersBy'
  | 'analyticsCustomers'
  | 'analyticsBuyerIdentities'
  | 'analyticsLowStock'
  | 'doMetric'
  | 'analyticsStock'
  | 'analyticsCashflow'
  | 'taxReportLines'
  | 'analyticsImportReset';
/** The states a refused cancel records as a delivery exception (the order left the store; COD-REFUSE-1). */
const EXCEPTION_NOTE_STATES = ['processing', 'shipped', 'delivered'];
function boundedInt(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    throw new MoneyError('BAD_ARGS', name, 400);
  return v;
}
export const MONEY_OP_NAMES: readonly MoneyOpName[] = [
  'loyaltyEarn',
  'loyaltyReverseEarned',
  'loyaltyReverseRedeemed',
  'loyaltyAward',
  'loyaltyInit',
  'loyaltyReviewBonus',
  'loyaltyCustomerPoints',
  'loyaltyExpire',
  'loyaltyBirthdays',
  'loyaltyHistory',
  'loyaltyMembers',
  'loyaltyStats',
  'loyaltyStoreTransactions',
  'loyaltyImport',
  'loyaltyImportState',
  'loyaltyMarkImported',
  'createOrder',
  'confirmPayment',
  'cancel',
  'expireHold',
  'instapayInitiate',
  'paymentIndexCheck',
  'paymentCreate',
  'paymentWebhook',
  'heldPaymentList',
  'refundBegin',
  'refundComplete',
  'refundRelease',
  'refundMatchClaim',
  'instapayRefundRecord',
  'manualRefundRecord',
  'refundIndeterminate',
  'refundBook',
  'refundFeeHold',
  'refundFeeRelease',
  'journalSale',
  'journalRefund',
  'journalRepairSales',
  'booksSelfCorrect',
  'booksPlan',
  'booksAlertsSent',
  'journalCorrectExcess',
  'journalStaleCount',
  'goldApplyRates',
  'goldDecidePending',
  'goldUpdateSettings',
  'goldRepriceProduct',
  'goldSetProductPricing',
  'goldBulkSwitchMode',
  'goldCreateVariant',
  'fanoutDisarm',
  'paymentEventRecord',
  'abandonStamp',
  'codMarkPaid',
  'codReceiptRepair',
  'codReceiptPending',
  'codReceiptPendingList',
  'codReceiptStaleCount',
  'trialBalance',
  'refundOverchargeSweep',
  'periodGlCredits',
  'accountTotals',
  'ciOrderStamp',
  'orderNotifyClaim',
  'statusFanoutClaim',
  'statusFanoutComplete',
  'markerClaim',
  'markerRelease',
  'refundNotifyClaim',
  'refundNotifyRelease',
  'reversalClaim',
  'affiliateCommission',
  'affiliateReverse',
  'affiliatePayout',
  'journalExpense',
  'journalStockAdjustment',
  'journalPoReceive',
  'journalRepostMissing',
  'journalManual',
  'journalReverseManual',
  'taxInputTotal',
  'backorderCancel',
  'backorderPaybacks',
  'backorderPaidBack',
  'bankLedgerSide',
  'stockValue',
  'reorderExpire',
  'reorderUpsert',
  'orderStatus',
  'quoteOrder',
  'fiscalRefund',
  'fiscalCancelSale',
  'searchOrders',
  'searchProducts',
  'eraseShopper',
  'finalizeErasure',
  'searchCustomers',
  'createAdminOrder',
  'recoveryCoupon',
  'returnCreate',
  'returnStatus',
  'returnCancel',
  'returnTracking',
  'returnClaim',
  'returnFinish',
  'returnRelease',
  'journalPartialReturn',
  'journalAmountOnlyRefund',
  'walletEntry',
  'receiptCreate',
  'receiptExtraction',
  'receiptGet',
  'receiptList',
  'receiptProof',
  'receiptSubmit',
  'receiptReject',
  'receiptImageDeleted',
  'receiptSweep',
  'importBatch',
  'importVariants',
  'barcodeFill',
  'barcodeEnsure',
  'orderStamp',
  'orderAnonymize',
  'lastPaidSales',
  'usageCounts',
  'expenseDraft',
  'r2References',
  'webhookEndpointCreate',
  'vectorPlan',
  'vectorCommit',
  'vectorStale',
  'vectorStatus',
  'vectorVisible',
  'expenseTransition',
  'searchLogRecord',
  'searchLogPurge',
  'searchInsights',
  'qrScanRecord',
  'viewRecord',
  'analyticsImportStatus',
  'analyticsImport',
  'analyticsImportFinish',
  'analyticsPeriod',
  'analyticsNetRevenue',
  'analyticsRefundQuote',
  'booksRefundNotBooked',
  'analyticsReturnFigures',
  'analyticsReturnMoney',
  'analyticsNetRevenueDays',
  'analyticsProductDays',
  'analyticsSales',
  'analyticsItems',
  'analyticsOrdersBy',
  'analyticsCustomers',
  'analyticsBuyerIdentities',
  'analyticsLowStock',
  'doMetric',
  'analyticsStock',
  'analyticsCashflow',
  'taxReportLines',
  'analyticsImportReset',
];

const TABLE = '_money_ops';
export const ensureMoneyOpsSchema = (db: SyncSql): void => {
  ensureKeyedSchema(db, TABLE);
  for (const s of INSTAPAY_RECEIPT_DDL) db.run(s, []);
  // the saved scope of a shopper erasure (Ruling CF-R6A-3); the registry classifies it, so it must exist before any customer subject
  db.run(ERASURE_LEDGER_DDL, []);
};

const ms = (v: unknown, what: string): number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
    ? v
    : (() => {
        throw new MoneyError('BAD_ARGS', what, 400);
      })();

const id = (v: unknown, what: string): string =>
  typeof v === 'string' && v.length > 0 && v.length <= 128
    ? v
    : (() => {
        throw new MoneyError('BAD_ARGS', what, 400);
      })();

type Args = Record<string, unknown>;
const OPS: Record<MoneyOpName, (db: SyncSql, storeId: string, a: Args) => unknown> = {
  /** LoyaltyService.earnPointsFromPurchase: `featureEnabled` is the platform `loyalty` flag, resolved by the caller; the merchant's switch is read in the store. */
  loyaltyEarn: (db, storeId, a) =>
    earnPointsFromPurchase(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      orderId: id(a.orderId, 'orderId'),
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyReverseEarned: (db, storeId, a) =>
    reverseEarnedPointsFromOrder(db, { storeId, orderId: id(a.orderId, 'orderId') }),
  loyaltyReverseRedeemed: (db, storeId, a) =>
    reverseRedeemedPointsFromOrder(db, { storeId, orderId: id(a.orderId, 'orderId') }),
  /** L-1: manual / referral / birthday award (LoyaltyService.awardBonusPoints). */
  loyaltyAward: (db, storeId, a) =>
    awardBonusPoints(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      points: a.points as number,
      type: a.type as string,
      description: typeof a.description === 'string' ? a.description : null,
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyInit: (db, storeId, a) =>
    initializeCustomerPoints(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      giveSignupBonus: a.giveSignupBonus !== false,
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyReviewBonus: (db, storeId, a) =>
    awardReviewBonus(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      productId: id(a.productId, 'productId'),
      reviewId: id(a.reviewId, 'reviewId'),
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyBirthdays: (db, storeId, a) =>
    awardBirthdays(db, {
      storeId,
      now: Date.now(),
      month: boundedInt(a.month, 'month', 1, 12),
      day: boundedInt(a.day, 'day', 1, 31),
      yearStart: boundedInt(a.yearStart, 'yearStart', 0, Number.MAX_SAFE_INTEGER),
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyExpire: (db, storeId, a) =>
    expirePoints(db, {
      storeId,
      now: Date.now(),
      after: typeof a.after === 'string' ? a.after : null,
      limit: typeof a.limit === 'number' ? a.limit : undefined,
    }),
  loyaltyCustomerPoints: (db, storeId, a) =>
    getCustomerPoints(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      featureEnabled: a.featureEnabled === true,
    }),
  loyaltyHistory: (db, storeId, a) =>
    getTransactionHistory(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      page: a.page as number | undefined,
      limit: a.limit as number | undefined,
    }),
  loyaltyMembers: (db, storeId, a) =>
    listMembers(db, {
      storeId,
      page: a.page as number | undefined,
      limit: a.limit as number | undefined,
      tier: typeof a.tier === 'string' ? a.tier : undefined,
    }),
  loyaltyStats: (db, storeId) => getLoyaltyStats(db, { storeId }),
  loyaltyStoreTransactions: (db, storeId, a) =>
    listStoreTransactions(db, {
      storeId,
      page: a.page as number | undefined,
      limit: a.limit as number | undefined,
      type: typeof a.type === 'string' ? a.type : undefined,
      customerId: typeof a.customerId === 'string' ? a.customerId : undefined,
      from: typeof a.from === 'number' ? a.from : null,
      to: typeof a.to === 'number' ? a.to : null,
    }),
  /** FP-2 one-off migration: Postgres-only ledger rows of a DO store, idempotent by transaction id. */
  loyaltyImport: (db, storeId, a) =>
    importLedgerRows(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      rows: Array.isArray(a.rows) ? (a.rows as never) : [],
      markDone: a.markDone === true,
    }),
  loyaltyImportState: (db, _storeId, a) =>
    importState(db, { customerId: typeof a.customerId === 'string' ? a.customerId : undefined }),
  // never records anything for a store without a loyalty config row (nothing was imported, nothing may be created)
  loyaltyMarkImported: (db, storeId, a) => {
    if (!loyaltyStoreConfig(db, storeId)) return { done: false };
    return markImported(db, {
      customerId: typeof a.customerId === 'string' ? a.customerId : undefined,
    });
  },
  /**
   * OrderService.create (Ruling CF-ORDERS-1): stock reserve, hold cap, coupon limit, loyalty redeem, wallet debit and the
   * order rows are ONE section. The caller never supplies `storeId` (bound by the DO) nor `now` (the DO clock).
   */
  createOrder: (db, storeId, a) => {
    const {
      storeId: _s,
      now: _n,
      locale,
      smsOptIn,
      source,
      orderNotes,
      ...rest
    } = a as Partial<CheckoutInput> & {
      locale?: string;
      smsOptIn?: boolean;
      source?: string;
      orderNotes?: string;
    };
    const placed = placeOrder(db, { ...(rest as CheckoutInput), storeId });
    // the columns the order service stamps that the pricing engine does not own (Postgres parity: notes, locale, sms opt-in, source)
    if (!placed.replayed)
      db.run(
        'UPDATE orders SET locale = ?, sms_opt_in = ?, source = ?, notes = ? WHERE id = ? AND store_id = ?',
        [
          typeof locale === 'string' ? locale : null,
          smsOptIn === true ? 1 : 0,
          typeof source === 'string' && source.length > 0 && source.length <= 32 ? source : 'web',
          typeof orderNotes === 'string' ? orderNotes : null,
          placed.orderId,
          storeId,
        ]
      );
    return placed;
  },
  /** The merchant confirms an InstaPay transfer (OrderService/instapay-confirmation): exactly once. */
  confirmPayment: (db, storeId, a) =>
    confirmInstapay(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      actorUserId: typeof a.actorUserId === 'string' ? a.actorUserId : null,
      proofSubmitted: a.proofSubmitted === true,
    }),
  /** updateStatus -> cancelled: status plus the whole reversal (stock, coupon, loyalty, wallet, backorders). */
  cancel: (db, storeId, a) => {
    const orderId = id(a.orderId, 'orderId');
    // The auto-cancel sweep (Ruling CF-JOBS-4): cancel only while the order is still unpaid, checked in the SAME section
    // as the cancel (Postgres: `SELECT ... FOR UPDATE` then the status change), so a payment that lands first wins.
    if (a.unpaidOnly === true) {
      const cur = db.all('SELECT payment_status FROM orders WHERE id = ? AND store_id = ?', [
        orderId,
        storeId,
      ])[0];
      if (cur && (cur.payment_status === 'paid' || cur.payment_status === 'refunded'))
        throw new MoneyError('ORDER_ALREADY_PAID', 'the order was paid; not cancelled', 409);
    }
    // Found-money 3393: the nightly sweep read its list a while ago; an order the merchant or shopper switched to cash since
    // then (a cash payment row now exists) is not abandoned, the shopper pays the courier. Decided in THIS section.
    if (a.unlessCod === true) {
      const cod = db.all("SELECT 1 FROM payments WHERE order_id = ? AND provider = 'cod' LIMIT 1", [
        orderId,
      ]);
      if (cod.length > 0)
        throw new MoneyError(
          'ORDER_SWITCHED_TO_CASH',
          'the order was switched to cash on delivery; not cancelled',
          409
        );
    }
    // The nightly sweep read the hold with its list a while ago: a payment of this order HELD for its amount (a message said money
    // was taken, short / over / another currency) since then is never abandoned, a person decides. Decided in THIS section.
    if (a.unlessHeld === true) {
      const held = db.all(
        "SELECT 1 FROM payments WHERE order_id = ? AND json_extract(metadata, '$.amountMismatch') = 1 LIMIT 1",
        [orderId]
      );
      if (held.length > 0)
        throw new MoneyError(
          'ORDER_PAYMENT_HELD',
          'a payment of this order is held for its amount; not cancelled',
          409
        );
    }
    // The shopper's own cancel (Ruling T01-CANCEL-1): only an order whose EVERY payment row is cash on delivery and none captured.
    // Decided in THIS section, not only in the service read before it: a gateway payment created for the order between that
    // read and this write (a pending non-COD row) must block the cancel, or a webhook could later settle money on a cancelled order.
    if (a.codOnly === true) {
      const pays = db.all('SELECT provider, status FROM payments WHERE order_id = ?', [orderId]);
      if (pays.some(p => p.status === 'completed'))
        throw new MoneyError('ORDER_ALREADY_PAID', 'the order was paid; not cancelled', 409);
      if (pays.length === 0 || pays.some(p => p.provider !== 'cod'))
        throw new MoneyError(
          'ORDER_NOT_CANCELLABLE',
          'a non-COD payment exists; not cancelled',
          409
        );
      // A carrier booking is a parcel (and a paid label) in the world: only a shipment that never became one lets the shopper
      // cancel and restock. Safe: `cancelled` and `creation_failed` (the booking never happened). Everything else blocks, including
      // `failed`, which in the carrier adapters means DELIVERY failed (lost, damaged, undeliverable, awaiting action): the parcel may
      // still be with the courier, so restocking would create stock that is not on the shelf.
      const live = db.all(
        "SELECT status FROM shipments WHERE order_id = ? AND status NOT IN ('cancelled', 'creation_failed')",
        [orderId]
      );
      if (live.length > 0)
        throw new MoneyError('ORDER_NOT_CANCELLABLE', 'a shipment exists; not cancelled', 409);
    }
    // A cancel that is only valid from given states (Fixes #614: a customer's WhatsApp "refused" must never cancel and
    // restock an order the merchant shipped a moment earlier). Read and decided in THIS section (the DO runs one op at a
    // time, no await between the read and the write), so a ship that lands first wins: the order is left as it is and the
    // refusal is recorded on it as a note for the merchant (a delivery exception), nothing else.
    if (Array.isArray(a.onlyFrom)) {
      const allowed = (a.onlyFrom as unknown[]).filter((x): x is string => typeof x === 'string');
      const cur = db.all(
        'SELECT status FROM orders WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
        [orderId, storeId]
      )[0];
      if (!cur) throw new MoneyError('ORDER_NOT_FOUND', 'order not found', 404);
      if (!allowed.includes(cur.status as string)) {
        // The note is a delivery exception: only an order that LEFT the store (processing / shipped / delivered) gets
        // it. An order the merchant cancelled or refunded in between gets nothing (a "stock not returned" note there
        // would be false and invite a manual double restock). Written once: a repeated refusal adds no second copy.
        const note = typeof a.exceptionNote === 'string' ? a.exceptionNote.slice(0, 500) : '';
        if (note && EXCEPTION_NOTE_STATES.includes(cur.status as string))
          db.run(
            "UPDATE orders SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ?1 ELSE notes || char(10) || ?1 END, updated_at = ?4 WHERE id = ?2 AND store_id = ?3 AND instr(COALESCE(notes, ''), ?1) = 0",
            [note, orderId, storeId, Date.now()]
          );
        return {
          orderId,
          kind: 'cancel',
          replayed: false,
          skipped: 'status_moved',
          status: cur.status as string,
          couponUnclaimed: false,
          walletReversed: 0,
          loyalty: { earnedReversed: 0, redeemedRecredited: 0 },
          backorderLinesCancelled: 0,
        };
      }
    }
    const r = cancelOrder(db, {
      storeId,
      orderId,
      restoreInventory: a.restoreInventory !== false,
    });
    // rollbackForPaymentFailure's paper trail: appended to the order notes in the same section
    if (!r.replayed && typeof a.note === 'string' && a.note.length > 0 && a.note.length <= 500)
      db.run(
        "UPDATE orders SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ?1 ELSE notes || char(10) || ?1 END WHERE id = ?2 AND store_id = ?3",
        [a.note, orderId, storeId]
      );
    return r;
  },
  /** An unconfirmed InstaPay hold whose window ran out is cancelled; 'skipped' when it is not (or no longer) expirable. */
  expireHold: (db, storeId, a) =>
    expireInstapay(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      proofSubmitted: a.proofSubmitted === true,
    }),
  /**
   * The payment exists in this store (Ruling NZ-MONEY-2): `StoreDO.moneyOp` then makes its index rows routable in D1 before it
   * answers, or answers 503. Called by every path that hands an EXISTING payment's reference out again (a replayed create).
   */
  paymentIndexCheck: (db, storeId, a) => {
    const paymentId = id(a.paymentId, 'paymentId');
    const found = db.all(
      'SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = ? AND o.store_id = ?',
      [paymentId, storeId]
    )[0];
    if (!found) throw new MoneyError('PAYMENT_NOT_FOUND', 'payment not found', 404);
    return { paymentId };
  },
  /** InstaPay hold + its pending payment (InstapayService.initiate); a replay while awaiting returns the same payment. */
  instapayInitiate: (db, storeId, a) =>
    initiateInstapay(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      expiresAt: a.expiresAt as number,
      providerRef: typeof a.providerRef === 'string' ? a.providerRef : null,
      metadata: a.metadata,
      actorUserId: typeof a.actorUserId === 'string' ? a.actorUserId : null,
    }),
  /** Payment row of an order (PaymentService.recordCreatedPayment, COD create); amount must equal the amount due. */
  paymentCreate: (db, storeId, a) =>
    createPayment(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      provider: id(a.provider, 'provider'),
      method: typeof a.method === 'string' ? a.method : null,
      amount: a.amount as number,
      currency: typeof a.currency === 'string' ? a.currency : undefined,
      transactionId: typeof a.transactionId === 'string' ? a.transactionId : null,
      invoiceId: typeof a.invoiceId === 'string' ? a.invoiceId : null,
      paymentUrl: typeof a.paymentUrl === 'string' ? a.paymentUrl : null,
      metadata: a.metadata,
    }),
  /**
   * A signed provider delivery (Paymob, Kashier, Fawry). The gateway confirmation (Kashier) is fetched by the Worker
   * OUTSIDE the DO and handed in as `confirmed`; a provider that needs it and has none is refused 503, nothing written.
   * The idempotency is in the data (`payment_event_log (provider, event_id)`), so a replay applies once with or without a key.
   */
  paymentWebhook: (db, storeId, a) =>
    applyPaymentEventSync(
      db,
      { ...(a.input as PaymentWebhookInput), storeId, now: undefined },
      (a.confirmed as ConfirmedTransaction | null | undefined) ?? null
    ),
  refundBegin: (db, storeId, a) =>
    beginRefund(db, {
      storeId,
      paymentId: id(a.paymentId, 'paymentId'),
      amount: typeof a.amount === 'number' ? a.amount : undefined,
      refundKey: typeof a.refundKey === 'string' ? a.refundKey : undefined,
      attemptKey: typeof a.attemptKey === 'string' ? a.attemptKey.slice(0, 200) : undefined,
      reason: typeof a.reason === 'string' ? a.reason : undefined,
      itemLevel: a.itemLevel === true,
    }),
  refundComplete: (db, storeId, a) =>
    completeRefund(db, {
      storeId,
      claimId: id(a.claimId, 'claimId'),
      refundId: id(a.refundId, 'refundId'),
      providerStatus: typeof a.providerStatus === 'string' ? a.providerStatus : undefined,
      reason: typeof a.reason === 'string' ? a.reason : undefined,
    }),
  /** Operator match of an executed refund claim to a held refund webhook (Ruling NZ-MONEY-6); `already_matched` = replay. */
  refundMatchClaim: (db, storeId, a) => ({
    result: matchRefundToClaim(db, {
      storeId,
      claimId: id(a.claimId, 'claimId'),
      providerRefundId: id(a.providerRefundId, 'providerRefundId'),
      actorUserId: id(a.actorUserId, 'actorUserId'),
      orderId: a.orderId === undefined ? undefined : id(a.orderId, 'orderId'),
    }),
  }),
  /** A merchant-recorded InstaPay refund (no gateway call): one section, idempotent on referenceKey (NZ-MONEY-6). */
  instapayRefundRecord: (db, storeId, a) =>
    recordInstapayRefund(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      referenceKey: id(a.referenceKey, 'referenceKey'),
      amountMinor: a.amountMinor as number,
      record:
        a.record && typeof a.record === 'object' && !Array.isArray(a.record)
          ? (a.record as Record<string, unknown>)
          : {},
      actorUserId: typeof a.actorUserId === 'string' ? a.actorUserId : null,
    }),
  /** The merchant's "I refunded it outside a provider" record on `refunded` (MONEYB-5), bounded by the order balance (#624). */
  manualRefundRecord: (db, storeId, a) =>
    recordManualRefund(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      method: typeof a.method === 'string' ? a.method.slice(0, 40) : 'other',
      reference: typeof a.reference === 'string' ? a.reference.slice(0, 120) : null,
      actorUserId: typeof a.actorUserId === 'string' ? a.actorUserId : null,
    }),
  refundRelease: (db, storeId, a) =>
    releaseRefund(db, {
      storeId,
      claimId: id(a.claimId, 'claimId'),
      reason: id(a.reason, 'reason'),
      error: typeof a.error === 'string' ? a.error : undefined,
    }),
  refundIndeterminate: (db, storeId, a) => {
    const lateRefund = markRefundIndeterminate(db, {
      storeId,
      claimId: id(a.claimId, 'claimId'),
      error: typeof a.error === 'string' ? a.error : 'unknown',
    });
    return lateRefund ? { ok: true, lateRefund } : { ok: true };
  },
  /** Full refund (`neither lines nor amount`) or a partial / store-credit refund (`refundKey` required): see `refundOrder`. */
  refundBook: (db, storeId, a) =>
    refundOrder(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      amount: typeof a.amount === 'number' ? a.amount : undefined,
      lines: Array.isArray(a.lines)
        ? (a.lines as { orderItemId: string; quantity: number }[])
        : undefined,
      refundKey: typeof a.refundKey === 'string' ? a.refundKey : undefined,
      walletCredit: typeof a.walletCredit === 'number' ? a.walletCredit : undefined,
      external: a.external === true,
      keepPaymentStatus: a.keepPaymentStatus === true,
      refuseIfNothingLeft: a.refuseIfNothingLeft === true,
      shipping: typeof a.shipping === 'number' ? a.shipping : undefined,
      method: typeof a.method === 'string' ? a.method : undefined,
      loyaltyAmount: typeof a.loyaltyAmount === 'number' ? a.loyaltyAmount : undefined,
      claimItems: Array.isArray(a.claimItems)
        ? (a.claimItems as { orderItemId: string; quantity: number }[])
        : undefined,
    }),
  /** The delivery fee a card refund holds before the provider call, and its release when nothing went out: see `holdRefundFee`. */
  refundFeeHold: (db, storeId, a) =>
    holdRefundFee(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      refundKey: id(a.refundKey, 'refundKey'),
      shipping: typeof a.shipping === 'number' ? a.shipping : NaN,
      ...(Array.isArray(a.items)
        ? { items: a.items as { orderItemId: string; quantity: number }[] }
        : {}),
      ...(typeof a.attemptKey === 'string' ? { attemptKey: a.attemptKey } : {}),
    }),
  refundFeeRelease: (db, storeId, a) =>
    releaseRefundFee(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      refundKey: id(a.refundKey, 'refundKey'),
    }),
  /** WalletService.applyEntry for a DO store (WALLET-GL-1): the ledger row, the balance and its GL half in one section. */
  walletEntry: (db, storeId, a) => {
    const r = applyWalletEntry(db, {
      storeId,
      customerId: id(a.customerId, 'customerId'),
      amount: typeof a.amount === 'number' ? a.amount : NaN,
      type: a.type as WalletEntryType,
      idempotencyKey: typeof a.idempotencyKey === 'string' ? a.idempotencyKey : '',
      orderId: typeof a.orderId === 'string' ? a.orderId : null,
      returnId: typeof a.returnId === 'string' ? a.returnId : null,
      actorId: typeof a.actorId === 'string' ? a.actorId : null,
      note: typeof a.note === 'string' ? a.note : null,
    });
    const e = db.all(
      `SELECT id, store_id, wallet_id, customer_id, amount, balance_after, type, order_id, return_id, idempotency_key, actor_id, note, created_at
         FROM wallet_transactions WHERE store_id = ? AND idempotency_key = ?`,
      [storeId, a.idempotencyKey]
    )[0];
    return { ...r, entry: e };
  },
  /** InstaPay order receipts (Ruling INSTAPAY-DO-1): `do/instapay-receipts.ts`. */
  receiptCreate: (db, storeId, a) =>
    createReceipt(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      paymentId: typeof a.paymentId === 'string' ? a.paymentId : null,
      storageKey: a.storageKey as string,
      mimeType: a.mimeType as string,
      sizeBytes: a.sizeBytes as number,
      sha256: a.sha256 as string,
    }),
  receiptExtraction: (db, storeId, a) =>
    recordExtraction(db, {
      storeId,
      receiptId: id(a.receiptId, 'receiptId'),
      status: a.status === 'done' ? 'done' : 'failed',
      extracted: a.extracted,
      confidence: typeof a.confidence === 'number' ? a.confidence : null,
      error: typeof a.error === 'string' ? a.error : null,
    }),
  receiptGet: (db, storeId, a) =>
    getReceipt(db, {
      storeId,
      receiptId: id(a.receiptId, 'receiptId'),
      orderId: typeof a.orderId === 'string' ? a.orderId : undefined,
    }),
  receiptList: (db, storeId, a) =>
    listReceipts(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      draftsOnly: a.draftsOnly === true,
    }),
  receiptProof: (db, storeId, a) =>
    proofState(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      sha256: typeof a.sha256 === 'string' ? a.sha256 : undefined,
      exceptId: typeof a.exceptId === 'string' ? a.exceptId : undefined,
    }),
  receiptSubmit: (db, storeId, a) =>
    submitReceipt(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      receiptId: id(a.receiptId, 'receiptId'),
      fields: a.fields as SubmitFields,
      referenceKey: id(a.referenceKey, 'referenceKey'),
      flags: Array.isArray(a.flags) ? (a.flags as string[]) : [],
      extractionStatus: String(a.extractionStatus ?? ''),
      expectedAmountMinor: typeof a.expectedAmountMinor === 'number' ? a.expectedAmountMinor : null,
      expectedReceiver: typeof a.expectedReceiver === 'string' ? a.expectedReceiver : null,
    }),
  receiptReject: (db, storeId, a) =>
    rejectReceipt(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      receiptId: id(a.receiptId, 'receiptId'),
      note: String(a.note ?? ''),
      actorId: typeof a.actorId === 'string' ? a.actorId : null,
    }),
  receiptImageDeleted: (db, storeId, a) =>
    markImageDeleted(db, { storeId, receiptId: id(a.receiptId, 'receiptId') }),
  receiptSweep: (db, storeId) => sweepRetention(db, { storeId }),
  /** One batch of the CSV import (Ruling IMPORT-DO-1): products, stock, links and variants in ONE section. */
  importBatch: (db, storeId, a) =>
    importProductsBatch(db, {
      storeId,
      rows: (a.rows as ImportRowPlan[]) ?? [],
      aiFields: (a.aiFields as string[]) ?? [],
      userId: typeof a.userId === 'string' ? a.userId : null,
    }),
  importVariants: (db, storeId, a) =>
    importVariantsForProduct(db, {
      storeId,
      productId: id(a.productId, 'productId'),
      variants: (a.variants as ImportVariantRow[]) ?? [],
      userId: typeof a.userId === 'string' ? a.userId : null,
    }),
  /** Missing in-store barcodes for existing items (Ruling BARCODE-DO-1): one section replaces the advisory lock. */
  barcodeFill: (db, storeId, a) =>
    generateMissingBarcodes(db, storeId, typeof a.limit === 'number' ? a.limit : 500),
  barcodeEnsure: (db, storeId, a) =>
    ensureBarcode(db, storeId, {
      productId: typeof a.productId === 'string' ? a.productId : undefined,
      variantId: typeof a.variantId === 'string' ? a.variantId : undefined,
    }),
  journalSale: (db, storeId, a) =>
    postOrderSaleJournal(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      deferCodApply: a.deferCodApply === true,
    }),
  /** Super-admin repair: re-book what a whole-sale reversal took beyond the refunds (`<orderId>:correction`); dry run only reports. */
  journalCorrectExcess: (db, storeId, a) => ({
    corrections: correctRefundExcess(db, {
      storeId,
      orderId: typeof a.orderId === 'string' ? id(a.orderId, 'orderId') : undefined,
      dryRun: a.dryRun !== false,
      ...(typeof a.graceMs === 'number' && a.graceMs >= 0 ? { graceMs: a.graceMs } : {}),
      ...(a.expect && typeof a.expect === 'object'
        ? { expect: a.expect as Record<string, string> }
        : {}),
    }),
  }),
  /** Lost post-payment fan-out reconcile (Ruling JOURNAL-RECONCILE-1): post the missing sale entries of paid orders. */
  journalRepairSales: (db, storeId, a) => {
    const r = repairMissingSaleJournals(db, {
      storeId,
      paidAfterMs: ms(a.paidAfterMs, 'paidAfterMs'),
      paidBeforeMs: ms(a.paidBeforeMs, 'paidBeforeMs'),
      take: typeof a.take === 'number' ? Math.min(Math.max(1, a.take), 500) : 200,
    });
    // the store's alarm cannot send an alert: its trimmed entries and the orders it could not book leave with this hourly job
    return { ...r, ...booksReport(db) };
  },
  /** The per-store switch of the self-correcting books (BOOKS-REPAIR-STEP1-1222); off unless this turned it on. */
  booksSelfCorrect: (db, storeId, a) => setBooksSwitch(db, storeId, a.on === true),
  /** The hourly job looked the store's plan up: with or without books. */
  booksPlan: (db, _storeId, a) => setBooksPlan(db, a.allowed === true),
  /** The hourly job delivered these books alerts; what it does not name here is reported again next hour. */
  booksAlertsSent: (db, _storeId, a) => {
    const ids = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
    return confirmBooksAlerts(db, {
      stuckOrderIds: ids(a.stuckOrderIds),
      trimmedIds: ids(a.trimmedIds),
    });
  },
  /**
   * Daily detection past the repair window (JOURNAL-RECONCILE-1): paid orders with no sale entry, paid before the UTC `day`'s
   * start minus `maxAgeHours`. Args are day-stable so the caller keys it per day: a replay the same day returns the stored
   * count with its original `countedAt`, which is how the sweep alerts once a day.
   */
  journalStaleCount: (db, storeId, a) => {
    const day = typeof a.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.day) ? a.day : '';
    const dayStart = Date.parse(`${day}T00:00:00Z`);
    if (!day || Number.isNaN(dayStart)) throw new MoneyError('BAD_ARGS', 'day', 400);
    const maxAgeHours = ms(a.maxAgeHours, 'maxAgeHours');
    // One counter that throws (a bad row, a schema gap) must not take the others down: each runs alone and a failure is
    // NAMED in `counterErrors` (the sweep pages on it), never read as "0 found".
    const counterErrors: string[] = [];
    const guarded = <T>(name: string, fn: () => T): T | undefined => {
      try {
        return fn();
      } catch {
        counterErrors.push(name);
        return undefined;
      }
    };
    return {
      missing:
        guarded('missing', () =>
          countStaleMissingSaleJournals(db, {
            storeId,
            paidBeforeMs: dayStart - maxAgeHours * 3_600_000,
          })
        ) ?? 0,
      refundExcess: guarded('refundExcess', () => countRefundJournalExcess(db, storeId)),
      refundMissing: guarded('refundMissing', () => countRefundJournalMissing(db, storeId)),
      storeCreditMissing: guarded('storeCreditMissing', () =>
        countStoreCreditJournalMissing(db, storeId)
      ),
      refundLoyaltyMissing: guarded('refundLoyaltyMissing', () =>
        countRefundLoyaltyMissing(db, storeId)
      ),
      ...(counterErrors.length > 0 ? { counterErrors } : {}),
      countedAt: Date.now(),
    };
  },
  journalRefund: (db, storeId, a) =>
    postRefundJournal(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      reason: typeof a.reason === 'string' ? a.reason : undefined,
    }),
  goldApplyRates: (db, storeId, a) =>
    applyGoldRates(
      db,
      storeId,
      a.input as ApplyRatesInput,
      a.feed
        ? {
            feed: a.feed as Record<string, unknown>,
            forcePending: a.forcePending === true,
            skipJumpGate: a.skipJumpGate === true,
          }
        : { userId: id(a.userId, 'userId') }
    ),
  goldDecidePending: (db, storeId, a) =>
    decidePendingGoldRate(
      db,
      storeId,
      id(a.rateId, 'rateId'),
      a.decision === 'reject' ? 'reject' : 'confirm',
      { userId: id(a.userId, 'userId') }
    ),
  goldUpdateSettings: (db, storeId, a) =>
    updateGoldSettings(db, storeId, a.input as GoldSettingsInput, {
      userId: id(a.userId, 'userId'),
    }),
  /** The stuck status-fanout sweep gives up on a transition a later status superseded: conditional, so a claimed one is left alone. */
  fanoutDisarm: (db, storeId, a) => ({
    disarmed:
      db.run(
        'UPDATE orders SET status_fanout_requested_at = NULL WHERE id = ? AND store_id = ? AND status_fanout_claimed_at IS NULL AND status_fanout_requested_at = ?',
        [id(a.orderId, 'orderId'), storeId, a.requestedAt as number]
      ).changes > 0,
  }),
  /** Background jobs (Ruling CF-JOBS-4): see `job-ops.ts`. */
  paymentEventRecord: (db, storeId, a) => recordPaymentEventOp(db, storeId, a),
  abandonStamp: (db, storeId, a) => abandonStampOp(db, storeId, a),
  trialBalance: (db, storeId) => trialBalanceOp(db, storeId),
  /** Nightly over-charge reconcile (MONEY-FACT-STORE-1 follow-up): see `refund-reconcile.ts`. */
  refundOverchargeSweep: (db, storeId, a) =>
    refundOverchargeSweepOp(db, storeId, Date.now(), {
      cap: typeof a.cap === 'number' ? a.cap : undefined,
    }),
  /** Non-money jobs (Ruling CF-JOBS-4): see `job-ops-b.ts`. */
  orderStamp: (db, storeId, a) => orderStampOp(db, storeId, a),
  codMarkPaid: (db, storeId, a) => codMarkPaidOp(db, storeId, a),
  codReceiptRepair: (db, storeId, a) => codReceiptRepairOp(db, storeId, a),
  codReceiptPending: (db, storeId, a) => codReceiptPendingOp(db, storeId, a),
  codReceiptPendingList: (db, storeId, a) => codReceiptPendingListOp(db, storeId, a),
  /** The payments still held for their amount, for the auto-cancel sweep's nightly reminder. Read only. */
  heldPaymentList: (db, storeId, a) => heldPaymentListOp(db, storeId, a),
  codReceiptStaleCount: (db, storeId, a) => codReceiptStaleCountOp(db, storeId, a),
  usageCounts: (db, storeId, a) => usageCountsOp(db, storeId, a),
  /** Per-store analytics on the DO (Ruling NZ-AN-1): see `analytics-ops.ts`. */
  searchLogRecord: (db, storeId, a) => searchLogRecordOp(db, storeId, a),
  searchLogPurge: (db, storeId, a) => searchLogPurgeOp(db, storeId, a),
  searchInsights: (db, storeId, a) => searchInsightsOp(db, storeId, a),
  qrScanRecord: (db, storeId, a) => qrScanRecordOp(db, storeId, a),
  viewRecord: (db, storeId, a) => viewRecordOp(db, storeId, a),
  analyticsImportStatus: (db, storeId) => analyticsImportStatusOp(db, storeId),
  analyticsImport: (db, storeId, a) => analyticsImportOp(db, storeId, a),
  analyticsImportFinish: (db, storeId, a) => analyticsImportFinishOp(db, storeId, a),
  /** Merchant analytics reads (analytics-reads.ts): reads, a retry is a fresh read. */
  analyticsPeriod: (db, storeId, a) => analyticsPeriodOp(db, storeId, a),
  analyticsNetRevenue: (db, storeId, a) => analyticsNetRevenueOp(db, storeId, a),
  /** STORE-QA-76: the admin refund / new-return dialogs' read (remaining refundable, per-line remaining qty, estimate for a selection). */
  analyticsRefundQuote: (db, storeId, a) =>
    quoteOrderRefund(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      walletFeature: a.walletFeature === true,
      items: Array.isArray(a.items)
        ? (a.items as { orderItemId: string; quantity: number }[])
        : undefined,
      refundKey: typeof a.refundKey === 'string' ? a.refundKey : undefined,
    }),
  /**
   * BOOKS 759: refunds the merchant gave that have no journal entry yet (the same count as the daily reconcile's `refundMissing`,
   * but asked now, so the merchant's needs-attention list can say so instead of waiting up to a day). Reads only.
   */
  booksRefundNotBooked: (db, storeId) => countRefundJournalMissing(db, storeId),
  /** What completing a return pays back per way of paying back (the Returns screen). A read. */
  analyticsReturnFigures: (db, storeId, a) =>
    returnFigures(db, {
      storeId,
      returnId: id(a.returnId, 'returnId'),
      refundOverrides: a.refundOverrides,
      walletFeature: a.walletFeature === true,
      deliveryFee: a.deliveryFee,
    }),
  /** What returns gave or will give back, outside the customer wallet and to it (list, drawer, messages). A read. */
  analyticsReturnMoney: (db, storeId, a) =>
    returnMoney(db, {
      storeId,
      returnIds: a.returnIds as string[] | undefined,
      orderId: a.orderId === undefined ? undefined : id(a.orderId, 'orderId'),
    }),
  analyticsNetRevenueDays: (db, storeId, a) => analyticsNetRevenueDaysOp(db, storeId, a),
  analyticsProductDays: (db, storeId, a) => analyticsProductDaysOp(db, storeId, a),
  analyticsSales: (db, storeId, a) => analyticsSalesOp(db, storeId, a),
  analyticsItems: (db, storeId, a) => analyticsItemsOp(db, storeId, a),
  analyticsOrdersBy: (db, storeId, a) => analyticsOrdersByOp(db, storeId, a),
  analyticsCustomers: (db, storeId, a) => analyticsCustomersOp(db, storeId, a),
  analyticsBuyerIdentities: (db, storeId, a) => analyticsBuyerIdentitiesOp(db, storeId, a),
  analyticsLowStock: (db, storeId, a) => analyticsLowStockOp(db, storeId, a),
  /** Operator metric (do-metrics.ts, Ruling DO-METRICS-1): read-only, count-only, allow-listed by NAME. */
  doMetric: (db, _storeId, a) => runDoMetric(db, a),
  analyticsStock: (db, storeId) => analyticsStockOp(db, storeId),
  analyticsCashflow: (db, storeId, a) => analyticsCashflowOp(db, storeId, a),
  taxReportLines: (db, storeId, a) => taxReportLinesOp(db, storeId, a),
  analyticsImportReset: (db, storeId, a) => analyticsImportResetOp(db, storeId, a),
  vectorStale: (db, storeId) => vectorStaleOp(db, storeId),
  vectorStatus: (db, storeId) => vectorStatusOp(db, storeId),
  vectorVisible: (db, storeId, a) => vectorVisibleOp(db, storeId, a),
  expenseTransition: (db, storeId, a) => expenseTransitionOp(db, storeId, a),
  vectorCommit: (db, storeId, a) => vectorCommitOp(db, storeId, a),
  vectorPlan: (db, storeId, a) => vectorPlanOp(db, storeId, a),
  webhookEndpointCreate: (db, storeId, a) => webhookEndpointCreateOp(db, storeId, a),
  r2References: (db, storeId, a) => r2ReferencesOp(db, storeId, a),
  expenseDraft: (db, storeId, a) => expenseDraftOp(db, storeId, a),
  lastPaidSales: (db, storeId, a) => lastPaidSalesOp(db, storeId, a),
  orderAnonymize: (db, storeId, a) => orderAnonymizeOp(db, storeId, a),
  periodGlCredits: (db, storeId, a) => periodGlCreditsOp(db, storeId, a),
  accountTotals: (db, storeId, a) => accountTotalsOp(db, storeId, a),
  ciOrderStamp: (db, storeId, a) => ciOrderStampOp(db, storeId, a),
  journalExpense: (db, storeId, a) => journalExpenseOp(db, storeId, a),
  journalStockAdjustment: (db, storeId, a) => journalStockAdjustmentOp(db, storeId, a),
  journalPoReceive: (db, storeId, a) => journalPoReceiveOp(db, storeId, a),
  journalRepostMissing: (db, storeId, a) => journalRepostMissingOp(db, storeId, a),
  /** Finance admin (Ruling NZ-FEAT-1): see `finance-ops.ts`. */
  journalManual: (db, storeId, a) => journalManualOp(db, storeId, a),
  journalReverseManual: (db, storeId, a) => journalReverseManualOp(db, storeId, a),
  taxInputTotal: (db, storeId, a) => taxInputTotalOp(db, storeId, a),
  /** cancelBackorder (Ruling NZ-FEAT-1): claim, deferred-cost flag, stock-debt heal and marker in one section. */
  backorderCancel: (db, storeId, a) => backorderCancelOp(db, storeId, a),
  backorderPaybacks: (db, storeId, a) => backorderPaybacks(db, storeId, id(a.orderId, 'orderId')),
  backorderPaidBack: (db, storeId, a) =>
    recordBackorderPayback(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      lineId: id(a.lineId, 'lineId'),
      amount: typeof a.amount === 'number' ? a.amount : 0,
      method: typeof a.method === 'string' ? a.method : '',
      reference: typeof a.reference === 'string' ? a.reference.slice(0, 100) : null,
    }),
  bankLedgerSide: (db, storeId, a) => bankLedgerSideOp(db, storeId, a),
  stockValue: (db, storeId) => stockValueOp(db, storeId),
  orderNotifyClaim: (db, storeId, a) => orderNotifyClaimOp(db, storeId, a),
  statusFanoutClaim: (db, storeId, a) => statusFanoutClaimOp(db, storeId, a),
  statusFanoutComplete: (db, storeId, a) => statusFanoutCompleteOp(db, storeId, a),
  markerClaim: (db, storeId, a) => markerClaimOp(db, storeId, a),
  markerRelease: (db, storeId, a) => markerReleaseOp(db, storeId, a),
  refundNotifyClaim: (db, storeId, a) => refundNotifyClaimOp(db, storeId, a),
  refundNotifyRelease: (db, storeId, a) => refundNotifyReleaseOp(db, storeId, a),
  reversalClaim: (db, storeId, a) => reversalClaimOp(db, storeId, a),
  affiliateCommission: (db, storeId, a) => affiliateCommissionOp(db, storeId, a),
  affiliateReverse: (db, storeId, a) => affiliateReverseOp(db, storeId, a),
  affiliatePayout: (db, storeId, a) => affiliatePayoutOp(db, storeId, a),
  reorderExpire: (db, storeId, a) => reorderExpireOp(db, storeId, a),
  reorderUpsert: (db, storeId, a) => reorderUpsertOp(db, storeId, a),
  /** OrderService.quote (dryRun): the totals and per-line prices of a cart, nothing reserved, nothing written. */
  quoteOrder: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a as Partial<CheckoutInput>;
    return quoteOrder(db, { ...(rest as CheckoutInput), storeId });
  },
  /** The plain status transitions (confirmed, processing, shipped, delivered): see `changeOrderStatus`. */
  orderStatus: (db, storeId, a) =>
    changeOrderStatus(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      status: typeof a.status === 'string' ? a.status : '',
      silentFanout: a.silentFanout === true,
      carrierCodAmount:
        typeof a.carrierCodAmount === 'number' &&
        Number.isSafeInteger(a.carrierCodAmount) &&
        a.carrierCodAmount >= 0
          ? a.carrierCodAmount
          : undefined,
    }),
  /** GoldRateService.setProductPricing (Ruling CF-LAST-1): spec, variant overrides and the re-price are ONE section. */
  goldSetProductPricing: (db, storeId, a) =>
    setGoldProductPricing(db, storeId, id(a.productId, 'productId'), {
      product: a.product as ProductPricingInput,
      variants: a.variants as VariantPricingInput[] | undefined,
    }),
  goldBulkSwitchMode: (db, storeId, a) =>
    bulkSwitchGoldMode(db, storeId, a.ids as string[], a.mode as 'fixed' | 'gold_rate'),
  /** The variant INSERT of GoldRateService.asRepricer, born priced, in one section (rolls back when a rate is missing). */
  goldCreateVariant: (db, storeId, a) =>
    createGoldVariant(
      db,
      storeId,
      id(a.productId, 'productId'),
      a.variant as NewVariant,
      (a.optionValueIds as string[] | undefined) ?? []
    ),
  /** The credit note / refund receipt of a refund event (order-refunded fanout), keyed per refund: see `issueRefundDocument`. */
  fiscalRefund: (db, storeId, a) => {
    let refundWithoutDocument: { orderId: string; error: string } | null = null;
    // a cancelled line whose money is not sent yet gets no refund document; the real refund issues it
    if (backorderBooksWait(db, storeId, id(a.orderId, 'orderId'), id(a.refundRef, 'refundRef')))
      return { document: null, refundWithoutDocument };
    const document = issueRefundDocument(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      refundRef: id(a.refundRef, 'refundRef'),
      amount:
        a.amount === 'remaining' || a.amount === 'refunded'
          ? a.amount
          : typeof a.amount === 'number'
            ? a.amount
            : 0,
      reason: typeof a.reason === 'string' ? a.reason : null,
      now: Date.now(),
      onRefundWithoutDocument: x => (refundWithoutDocument = x),
    });
    return { document, refundWithoutDocument };
  },
  /** A sale cancelled before any money was taken keeps its number, marked cancelled (MONEYB-1). */
  fiscalCancelSale: (db, storeId, a) => ({
    document: cancelSaleDocument(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      now: Date.now(),
    }),
  }),
  /** The admin order-list search (Ruling CF-R4-1): the id sets of the order-number, registered-customer and guest-contact arms. A read; a retry is a fresh read. */
  searchOrders: (db, storeId, a) =>
    searchOrderIds(
      db,
      storeId,
      typeof a.search === 'string' ? a.search : '',
      typeof a.numberLimit === 'number' && a.numberLimit > 0 ? a.numberLimit : undefined
    ),
  /** The store-owned half of a shopper's account erasure (Ruling CF-R6A-3), one section; idempotent by construction. */
  eraseShopper: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a as Partial<EraseShopperInput>;
    return eraseShopper(db, { ...(rest as EraseShopperInput), storeId });
  },
  /** The erasure finished: the saved scope (ids and hashes) is deleted (Ruling CF-R6A-3). */
  finalizeErasure: (db, storeId, a) =>
    finalizeErasure(db, { storeId, userId: id(a.userId, 'userId') }),
  /** Product lexical search (admin palette, lists, storefront; Ruling CF-R6A-1): the ids, best name match first. A read. */
  searchProducts: (db, storeId, a) => {
    const o = (a.opts ?? {}) as Record<string, unknown>;
    return searchProductIdSet(db, storeId, typeof a.raw === 'string' ? a.raw : '', {
      scope: o.scope === 'storefront' ? 'storefront' : 'admin',
      field: o.field === 'name' ? 'name' : o.field === 'doc' ? 'doc' : undefined,
      limit: typeof o.limit === 'number' ? o.limit : undefined,
      includeDeleted: o.includeDeleted === true,
      withSku: typeof o.withSku === 'boolean' ? o.withSku : undefined,
      order:
        o.order === 'featured' ? 'featured' : o.order === 'similarity' ? 'similarity' : undefined,
      franco: typeof o.franco === 'boolean' ? o.franco : undefined,
    });
  },
  /** Registered-customer and guest-order matching for the admin palette and customer typeahead (Ruling CF-R6A-1). A read. */
  searchCustomers: (db, storeId, a) =>
    matchingCustomers(db, storeId, typeof a.q === 'string' ? a.q : '', {
      userCap: typeof a.userCap === 'number' && a.userCap > 0 ? a.userCap : undefined,
      guestCap: typeof a.guestCap === 'number' && a.guestCap > 0 ? a.guestCap : undefined,
    }),
  /** A merchant's manual order (Ruling CF-R4-2): priced from the DO's rows, stock reserved (422 INSUFFICIENT_STOCK unless overridden, STOCK-SYMMETRY-1), overrides recorded in the section. */
  createAdminOrder: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a as Partial<AdminOrderInput>;
    return placeAdminOrder(db, { ...(rest as AdminOrderInput), storeId });
  },
  /**
   * The abandoned-cart step-3 recovery coupon (Ruling CF-R4-5): created once per cart (the code is derived from the cart),
   * re-activated with a fresh expiry when it already exists, and linked to the cart, in ONE section. The upsert and the link
   * are two Postgres statements; here a crash between them cannot leave an unlinked coupon.
   */
  recoveryCoupon: (db, storeId, a) => {
    const abandonedCartId = id(a.abandonedCartId, 'abandonedCartId');
    const code = id(a.code, 'code');
    const percent = a.percent;
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > 100)
      throw new MoneyError('BAD_ARGS', 'percent', 400);
    const expiresAt = a.expiresAt;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt))
      throw new MoneyError('BAD_ARGS', 'expiresAt', 400);
    const maxDiscount = typeof a.maxDiscount === 'number' ? a.maxDiscount : null;
    return db.transactionSync(() => {
      const cart = db.all('SELECT id FROM abandoned_carts WHERE id = ? AND store_id = ?', [
        abandonedCartId,
        storeId,
      ])[0];
      if (!cart) throw new MoneyError('NOT_FOUND', 'abandoned cart not found', 404);
      const existing = db.all('SELECT id FROM coupons WHERE store_id = ? AND code = ?', [
        storeId,
        code,
      ])[0];
      let couponId: string;
      if (existing) {
        couponId = existing.id as string;
        db.run('UPDATE coupons SET expires_at = ?, is_active = 1, updated_at = ? WHERE id = ?', [
          expiresAt,
          Date.now(),
          couponId,
        ]);
      } else {
        couponId = crypto.randomUUID();
        db.run(
          "INSERT INTO coupons (id, store_id, code, name, type, value, max_discount, usage_limit, usage_limit_per_user, expires_at, is_active, scope_product_ids, scope_category_ids) VALUES (?, ?, ?, 'Cart Recovery Coupon', 'percentage', ?, ?, 1, 1, ?, 1, '[]', '[]')",
          [couponId, storeId, code, percent, maxDiscount, expiresAt]
        );
      }
      db.run('UPDATE abandoned_carts SET coupon_id = ? WHERE id = ? AND store_id = ?', [
        couponId,
        abandonedCartId,
        storeId,
      ]);
      return { couponId, created: !existing };
    });
  },
  /** The Return row lifecycle and the partial-return journal (Ruling CF-RETURNS-1): see `do/returns.ts`. */
  returnCreate: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a;
    return createReturn(db, {
      ...(rest as unknown as Parameters<typeof createReturn>[1]),
      storeId,
    });
  },
  returnStatus: (db, storeId, a) =>
    setReturnStatus(db, {
      storeId,
      returnId: id(a.returnId, 'returnId'),
      status: typeof a.status === 'string' ? a.status : '',
      userId: typeof a.userId === 'string' ? a.userId : '',
      notes: typeof a.notes === 'string' ? a.notes : undefined,
    }),
  /** RETURN-CANCEL-1216: cancel an approved return until its refund starts; no money, no stock. */
  returnCancel: (db, storeId, a) =>
    cancelReturn(db, {
      storeId,
      returnId: id(a.returnId, 'returnId'),
      userId: typeof a.userId === 'string' ? a.userId : '',
      reason: typeof a.reason === 'string' ? a.reason : '',
    }),
  returnTracking: (db, storeId, a) =>
    setReturnTracking(db, {
      storeId,
      returnId: id(a.returnId, 'returnId'),
      trackingNumber: typeof a.trackingNumber === 'string' ? a.trackingNumber : '',
    }),
  returnClaim: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a;
    return claimReturn(db, { ...(rest as unknown as Parameters<typeof claimReturn>[1]), storeId });
  },
  returnFinish: (db, storeId, a) => {
    const { storeId: _s, now: _n, ...rest } = a;
    return finishReturn(db, {
      ...(rest as unknown as Parameters<typeof finishReturn>[1]),
      storeId,
    });
  },
  returnRelease: (db, storeId, a) =>
    releaseReturn(db, { storeId, returnId: id(a.returnId, 'returnId') }),
  journalPartialReturn: (db, storeId, a) =>
    postPartialReturnJournal(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      refundKey: id(a.refundKey, 'refundKey'),
      items: Array.isArray(a.items) ? (a.items as { orderItemId: string; quantity: number }[]) : [],
    }),
  journalAmountOnlyRefund: (db, storeId, a) =>
    postAmountOnlyRefundJournal(db, {
      storeId,
      orderId: id(a.orderId, 'orderId'),
      refundKey: id(a.refundKey, 'refundKey'),
      amount: a.amount as number,
    }),
  goldRepriceProduct: (db, storeId, a) => ({
    repriced: repriceGoldProduct(db, storeId, id(a.productId, 'productId')),
  }),
};

/** Run one money operation for `storeId`. THROWS `MoneyError` for a refusal; everything it wrote is rolled back with it. */
export function runMoneyOp(
  db: SyncSql,
  storeId: string,
  op: string,
  args: unknown,
  key?: string,
  now: () => number = Date.now
): unknown {
  if (!Object.prototype.hasOwnProperty.call(OPS, op))
    throw new MoneyError('MONEY_OP_NOT_ALLOWED', `money operation ${op}`, 400);
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new MoneyError('BAD_ARGS', 'args', 400);
  // money alerts raised inside the operation (a trimmed give-back, #659 B2) leave the DO only with a COMMITTED result
  takeMoneyAlerts();
  try {
    return runKeyed(db, TABLE, op, args, key, now, () => {
      const out = OPS[op as MoneyOpName](db, storeId, args as Args);
      const moneyAlerts = takeMoneyAlerts();
      return moneyAlerts.length > 0 && out && typeof out === 'object' && !Array.isArray(out)
        ? { ...(out as Record<string, unknown>), moneyAlerts }
        : out;
    });
  } finally {
    takeMoneyAlerts();
  }
}
