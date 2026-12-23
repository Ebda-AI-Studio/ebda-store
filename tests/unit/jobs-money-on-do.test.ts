/**
 * Ruling CF-JOBS-4: the money jobs that serve a store on its Durable Object. Each job here is proved on the DO path:
 * it is not refused, it reads and writes the store ONLY through the DO (the Postgres `prisma` mock is never touched), and
 * what it records goes through the DO op. The double-fire (a job delivered twice runs once) is proved on real workerd in
 * apps/api/workers-do/jobs-money.test.ts; the DO ops themselves in packages/repo/test/do-job-ops.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orderRefundedTemplate } from '../../apps/api/src/services/email-templates/order-refunded';
import type { OrderRefundEmailData } from '../../apps/api/src/services/email.service';
vi.mock('@api/lib/store-operational', () => ({
  STORE_NOT_OPERATIONAL: 'STORE_NOT_OPERATIONAL',
  isStoreOperational: (s: unknown) => s === 'active',
  storeOperational: async () => true,
  isPaidForReceipt: (s: unknown) => s === 'completed',
  storeMayMessageCustomers: async () => true,
  assertStoreOperational: async () => undefined,
  activeStoreIds: async () => ({ has: () => true }) as unknown as Set<string>,
  requireOperationalStore: (_q: unknown, _r: unknown, next: () => void) => next(),
}));
import { readFileSync } from 'node:fs';

const DO_STORE = '09b5dbd1-1774-49b5-b781-e06d0ee7b0fe';

const h = vi.hoisted(() => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, p) => {
        throw new Error(`Postgres touched: prisma.${String(p)}`);
      },
    }
  ),
  doDb: {
    order: { findMany: vi.fn(), findUnique: vi.fn() },
    payment: { findMany: vi.fn() },
    store: { findUnique: vi.fn() },
    paymentEvent: { findMany: vi.fn() },
    // the sale posting looks for pre-sale refunds to replay (replayPreSaleRefunds): none here
    journalEntry: { findFirst: vi.fn() },
    orderEvent: { findMany: vi.fn() },
    storeWhatsAppLink: { findUnique: vi.fn() },
    storeWhatsAppConsent: { findMany: vi.fn() },
    warehouse: { findFirst: vi.fn() },
  } as Record<string, Record<string, ReturnType<typeof vi.fn>>>,
  money: {
    paymentEventRecord: vi.fn(async () => ({ recorded: true })),
    abandonStamp: vi.fn(async () => ({ stamped: true })),
    trialBalance: vi.fn(async () => ({ debit: 100, credit: 100 })),
    refundOverchargeSweep: vi.fn(
      async (): Promise<{
        scanned: number;
        found: number;
        unchanged: number;
        changed: Array<Record<string, unknown>>;
        errors: string[];
        capped: boolean;
      }> => ({ scanned: 0, found: 0, unchanged: 0, changed: [], errors: [], capped: false })
    ),
    periodGlCredits: vi.fn(async () => ({ total: 50 })),
    journalSale: vi.fn(async () => ({ posted: true, entries: 2 })),
    journalRepairSales: vi.fn(
      async (): Promise<{
        repaired: Array<{ orderId: string; orderNumber: string; entries: number }>;
        failed: Array<{ orderId: string; orderNumber: string; error: string }>;
      }> => ({ repaired: [], failed: [] })
    ),
    booksPlan: vi.fn(async (a: { allowed: boolean }) => a),
    booksAlertsSent: vi.fn(async (_a: { stuckOrderIds: string[]; trimmedIds: string[] }) => ({
      confirmed: 1,
    })),
    journalStaleCount: vi.fn(async () => ({ missing: 0, countedAt: Date.now() })),
    codReceiptStaleCount: vi.fn(async () => ({ missing: 0, countedAt: Date.now() })),
    codReceiptRepair: vi.fn(
      async (): Promise<{
        repaired: Array<{ orderId: string; orderNumber: string; status: string }>;
        failed: Array<{ orderId: string; orderNumber: string; status: string; error?: string }>;
      }> => ({ repaired: [], failed: [] })
    ),
    journalRefund: vi.fn(async () => ({ reversed: 2 })),
    orderNotifyClaim: vi.fn(async () => ({ claimed: true })),
    statusFanoutClaim: vi.fn(async () => ({ claimed: true })),
    statusFanoutComplete: vi.fn(async () => ({ completed: true })),
    cancel: vi.fn(async () => ({ replayed: true })),
    fiscalRefund: vi.fn(async () => ({ document: { number: 'CN-1' } })),
    fiscalCancelSale: vi.fn(async () => ({ document: null })),
    markerClaim: vi.fn(async () => ({ claimed: true })),
    markerRelease: vi.fn(async () => ({ released: 1 })),
    refundNotifyClaim: vi.fn(async () => ({ channels: ['email', 'dispatch', 'push'] })),
    analyticsReturnMoney: vi.fn(async () => ({ returns: {}, orderWalletBack: 0 })),
    refundNotifyRelease: vi.fn(async () => ({ released: ['email'] })),
    reversalClaim: vi.fn(async () => ({ claimed: true })),
    affiliateReverse: vi.fn(async () => ({ amount: null })),
    journalExpense: vi.fn(async () => ({ posted: true })),
    journalStockAdjustment: vi.fn(async () => ({ posted: true })),
    journalPoReceive: vi.fn(async () => ({ posted: true, entries: 1 })),
  },
  stock: {
    reconcileWarehouseAll: vi.fn(async () => ({
      skusReconciled: 3,
      skusFailed: 0,
      more: false,
      nextKey: null,
    })),
    reconcileWarehouseSku: vi.fn(async () => ({ reconciled: true, diff: 0 })),
    repostCodRemittances: vi.fn(async () => ({
      entries: 0,
      lines: 0,
      stillPending: 0,
      skipped: [] as string[],
      courierPayable: [] as Array<{ carrier: string; amount: number }>,
      courierPayableChanged: [] as Array<{ carrier: string; amount: number }>,
      beforeCutover: [] as Array<{ carrier: string; lines: number; gross: number; fee: number }>,
      beforeCutoverChanged: false,
    })),
    sweepCodUnappliedReceipts: vi.fn(async () => ({
      applied: 0,
      orders: 0,
      failed: [] as Array<{ orderId: string; code: string }>,
      parked: 0,
      parkedChanged: false,
    })),
  },
  reconcileSku: vi.fn(async () => ({ reconciled: false, diff: 0 })),
  userRow: null as Record<string, unknown> | null,
  sendConfirmation: vi.fn(async () => undefined),
  sendPaymentSuccess: vi.fn(async () => undefined),
  sendShipped: vi.fn(async () => undefined),
  sendRefunded: vi.fn(async () => undefined),
  createShipment: vi.fn(async () => ({ id: 'sh1', status: 'created' })),
  send: vi.fn(async () => undefined),
  sendAlert: vi.fn(async () => 'sent'),
  featureEnabled: vi.fn(async (_storeId: string, _key: string) => true),
  sendStoreEvents: vi.fn(async () => undefined),
  handleWebhook: vi.fn(async () => ({ success: true, status: 'completed', orderId: 'o1' })),
  inbox: {
    get: vi.fn(),
    update: vi.fn(async () => undefined),
  },
}));

vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    prisma: h.prisma,
    extra: {
      currentStoreId: () => DO_STORE,
      storeDirectory: async () => [
        { id: DO_STORE, name: 'Demo', slug: 'demo', accountingEnabled: true },
      ],
      runInTenantContext: async () => {
        throw new Error('Postgres touched: runInTenantContext');
      },
      // `Store` / `User` are platform rows, still read from Postgres: only those two models may be asked of withStore
      withStore: async (_s: string, fn: (tx: unknown) => unknown) =>
        fn({
          store: { findUnique: async () => ({ name: 'Demo', settings: {} }) },
          user: { findFirst: async () => h.userRow },
        }),
    },
  })
);
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async (storeId: string) => ({
    storeId,
    backend: 'do',
    db: h.doDb,
    money: h.money,
  }),
  storeMoney: async () => h.money,
  storeStock: async () => h.stock,
  storeDb: async () => h.doDb,
  runInJobRepoScope: <T>(fn: () => T) => fn(),
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    send: h.send,
    createFunction: (options: unknown, handler: unknown) => ({ options, handler }),
  },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.sendAlert }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ webhookInbox: h.inbox }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: { handleWebhook: h.handleWebhook },
}));
vi.mock('@api/lib/wa/events', () => ({
  buildStoreEvent: async (input: unknown) => input,
  sendStoreEvents: h.sendStoreEvents,
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: h.featureEnabled },
}));
vi.mock('@api/services/sentry.service', () => ({
  SentryService: { captureException: vi.fn(), captureMessage: vi.fn() },
}));
vi.mock('@api/lib/wa/plan-state', () => ({
  PLAN_CHANGED_EVENT: 'store/plan-changed',
  planChangedInput: async () => ({ input: { type: 'plan.changed' }, seed: 'plan:x' }),
}));
vi.mock('@api/lib/wa/standing-state', () => ({
  STANDING_CHANGED_EVENT: 'store/standing-changed',
  standingInput: async () => ({
    input: { type: 'store.reactivated' },
    seed: 'standing:x',
    deleted: false,
  }),
}));
vi.mock('@api/services/shipping-carrier.service', () => ({
  shippingCarrierService: {
    createShipmentForOrder: h.createShipment,
    // the default courier has automatic booking switched on (COURIER-BOOK-BY-HAND-1: off unless the shop did)
    autoBookCarrier: async () => 'bosta',
  },
}));
vi.mock('@api/services/onesignal.service', () => ({
  OneSignalService: {
    notifyAdminsOfShipmentFailure: vi.fn(),
    notifyAdminsOfOrder: vi.fn(async () => undefined),
    notifyOrdersAppOfOrder: vi.fn(async () => undefined),
    notifyAdminsOfRefund: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: {
    sendOrderConfirmation: h.sendConfirmation,
    sendPaymentSuccess: h.sendPaymentSuccess,
    sendOrderShipped: h.sendShipped,
    sendOrderRefunded: h.sendRefunded,
    sendOrderCancelledNotCharged: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('@api/services/affiliate.service', () => ({
  affiliateService: {
    reverseCommission: vi.fn(async () => null),
    processCommission: vi.fn(),
    orderCameBack: async () => false,
  },
}));
vi.mock('@api/services/warehouse.service', () => ({
  WarehouseService: {
    reconcileWarehouseStockToAggregate: h.reconcileSku,
    // the real service pages the DO op; this stand-in does the same single call so the sweep test stays about the job
    backfillReconcileAll: async () => {
      const r = await h.stock.reconcileWarehouseAll({ limit: 500, afterKey: null });
      return { skusReconciled: r.skusReconciled, skusFailed: r.skusFailed };
    },
  },
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateStoreProductCaches: vi.fn(async () => undefined),
}));
vi.mock('@api/services/redis.service', () => ({ redis: { exists: vi.fn(), set: vi.fn() } }));

import { MONEY_JOBS, PORTED_JOBS, PORTED_MONEY_JOBS } from '@api/lib/jobs/job-data';
import { decideRunForStore, doStoreIds } from '@api/lib/jobs/do-guard';
import { sweepStoresDb } from '@api/lib/jobs/store-db';
import { SentryService } from '@api/services/sentry.service';
import { handleOrderCreatedStuckSweep } from '@api/lib/inngest/functions/order-created-stuck-sweep';
import { handlePaymentReconcileSweep } from '@api/lib/inngest/functions/payment-reconcile-sweep';
import { paymentWebhookProcess } from '@api/lib/inngest/functions/payment-webhook-process';
import { accountingPostOrderJournal } from '@api/lib/inngest/functions/accounting-post-order-journal';
import { accountingPostRefundJournal } from '@api/lib/inngest/functions/accounting-post-refund-journal';
import { accountingPostExpenseJournal } from '@api/lib/inngest/functions/accounting-post-expense-journal';
import { accountingPostPoReceiveJournal } from '@api/lib/inngest/functions/accounting-post-po-receive-journal';
import { accountingPostStockAdjustmentJournal } from '@api/lib/inngest/functions/accounting-post-stock-adjustment-journal';
import { handleOrderStatusChanged } from '@api/lib/inngest/functions/order-status-changed';
import { handleOrderRefunded } from '@api/lib/inngest/functions/order-refunded';
import { orderCreated } from '@api/lib/inngest/functions/order-created';
import { notificationDispatcher } from '@api/services/notification-dispatcher.service';
import { renderSmsTemplate, SMS_TEMPLATES } from '../../packages/shared/src/notifications';
import { bookShipment } from '@api/lib/inngest/functions/shipment-create';
import { accountingDailyClose } from '@api/lib/inngest/functions/accounting-daily-close';
import { sweepAllWarehouseStores } from '@api/lib/inngest/functions/warehouse-reconcile-sweep';
import { emitStoreEventsFor, waPlanSync } from '@api/lib/inngest/functions/wa-store-events';

const alarm = { data: { alarm: true, storeId: DO_STORE } };
const step = {
  run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => {
    const v = await fn();
    return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.userRow = null;
  for (const m of Object.values(h.doDb)) for (const f of Object.values(m)) f.mockReset();
  h.doDb.payment.findMany.mockResolvedValue([]);
  vi.stubEnv('JOBS_ON_DO', '1');
  vi.stubEnv('STORE_DO_ENABLED_IDS', DO_STORE);
});

describe('the ported money jobs are not refused for a DO store; the unported ones still are', () => {
  it('every ported job runs; every job still in MONEY_JOBS is refused with a P0 class', async () => {
    expect((await doStoreIds()).has(DO_STORE)).toBe(true);
    for (const id of [...PORTED_MONEY_JOBS, 'wa-store-events', ...PORTED_JOBS])
      expect(await decideRunForStore({ id } as never, DO_STORE), id).toEqual({ run: true });
    for (const id of MONEY_JOBS)
      expect(await decideRunForStore({ id } as never, DO_STORE), id).toMatchObject({
        run: false,
        money: true,
      });
  });
});

describe('sweepStoresDb', () => {
  it('a DO store alarm reads the store through its Durable Object and never opens Postgres', async () => {
    h.doDb.order.findMany.mockResolvedValue([
      { id: 'b', n: 2 },
      { id: 'a', n: 1 },
    ]);
    const rows = await sweepStoresDb(alarm, {
      fetch: (storeId, db) => db.order.findMany({ where: { storeId } } as never) as never,
      orderKey: (r: { n: number }) => r.n,
      take: 1,
    });
    expect(rows).toEqual([{ id: 'a', n: 1 }]);
    expect(h.doDb.order.findMany).toHaveBeenCalledWith({ where: { storeId: DO_STORE } });
  });
});

describe('order-created-stuck-sweep on a DO store', () => {
  it('finds the paid-but-unnotified order in the DO and re-sends order/created', async () => {
    h.doDb.order.findMany.mockResolvedValue([
      { id: 'o1', storeId: DO_STORE, locale: 'ar', createdAt: new Date(Date.now() - 20 * 60_000) },
    ]);
    const r = await handleOrderCreatedStuckSweep(step, alarm);
    expect(r.resent).toBe(1);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'order/created',
        data: expect.objectContaining({ storeId: DO_STORE }),
      })
    );
  });

  it('starts the owner mail again for the cash and InstaPay orders of the last 6 hours only; one failed start stops nothing', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.doDb.store.findUnique.mockResolvedValue({ settings: { emailMeNewOrders: true } });
    h.doDb.payment.findMany.mockResolvedValue([{ orderId: 'cash-1' }, { orderId: 'insta-1' }]);
    h.send.mockRejectedValueOnce(new Error('workflows down'));
    const before = Date.now();
    await handleOrderCreatedStuckSweep(step, alarm);
    const { where } = h.doDb.payment.findMany.mock.calls[0]![0] as {
      where: { order: unknown; provider: unknown; createdAt: { gt: Date; lt: Date } };
    };
    expect(where).toMatchObject({
      order: { storeId: DO_STORE },
      provider: { in: ['cod', 'instapay'] },
    });
    expect(before - where.createdAt.gt.getTime()).toBeLessThanOrEqual(6 * 3_600_000);
    expect(before - where.createdAt.lt.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 5_000);
    expect(h.send.mock.calls.map(c => (c as unknown[])[0])).toEqual(
      ['cash-1', 'insta-1'].map(orderId => ({
        name: 'order/placed',
        data: { orderId, storeId: DO_STORE },
      }))
    );
  });

  it('starts no owner mail for a shop that has it switched off', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.doDb.store.findUnique.mockResolvedValue({ settings: { emailMeNewOrders: false } });
    h.doDb.payment.findMany.mockResolvedValue([{ orderId: 'cash-1' }]);
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('a failed check of the owner mails does not stop the re-send of the paid orders', async () => {
    h.doDb.store.findUnique.mockRejectedValue(new Error('read failed'));
    h.doDb.order.findMany.mockResolvedValue([
      { id: 'o1', storeId: DO_STORE, locale: 'ar', createdAt: new Date(Date.now() - 20 * 60_000) },
    ]);
    expect((await handleOrderCreatedStuckSweep(step, alarm)).resent).toBe(1);
  });
});

describe('order-created-stuck-sweep: journal reconcile (Ruling JOURNAL-RECONCILE-1)', () => {
  it('a DO store tick posts the missing sale entries over paid 10 min .. 72 h ago and reports the repair (info)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.journalRepairSales.mockResolvedValueOnce({
      repaired: [{ orderId: 'o1', orderNumber: 'ORD-1', entries: 2 }],
      failed: [],
    });
    const before = Date.now();
    const r = await handleOrderCreatedStuckSweep(step, alarm);
    expect(r.journalsRepaired).toBe(1);
    const arg = h.money.journalRepairSales.mock.calls[0]![0] as unknown as {
      paidAfterMs: number;
      paidBeforeMs: number;
    };
    expect(arg.paidBeforeMs).toBeLessThanOrEqual(before - 10 * 60_000 + 5_000);
    expect(arg.paidBeforeMs - arg.paidAfterMs).toBe(72 * 3_600_000 - 10 * 60_000);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'info',
        source: 'journal.reconcile.repaired',
        store: expect.objectContaining({ id: DO_STORE }),
      })
    );
  });
  it('an order that cannot be posted pages P1', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.journalRepairSales.mockResolvedValueOnce({
      repaired: [],
      failed: [{ orderId: 'o2', orderNumber: 'ORD-2', error: 'ACCOUNT_NOT_FOUND' }],
    });
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', source: 'journal.reconcile.failed' })
    );
  });
  it('a courier receipt that could not be applied pages P1 with the order, even when nothing else is wrong', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.journalRepairSales.mockResolvedValueOnce({
      repaired: [],
      failed: [],
      applyFailed: [{ orderId: 'o3', orderNumber: 'ORD-3', error: 'ACCOUNT_NOT_FOUND' }],
    } as never);
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(1);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'journal.reconcile.cod_apply_failed',
        store: expect.objectContaining({ id: DO_STORE }),
        body: expect.stringContaining('ACCOUNT_NOT_FOUND'),
        context: expect.objectContaining({ orders: ['ORD-3'] }),
      })
    );
  });
  it('a daily counter that failed pages P1 by name once a day, never read as "0 found"', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    const counted = (countedAt: number) =>
      ({ missing: 0, counterErrors: ['refundMissing'], countedAt }) as never;
    h.money.journalStaleCount.mockResolvedValueOnce(counted(Date.now()));
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(1);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'journal.reconcile.counter_failed',
        body: expect.stringContaining('refundMissing'),
        context: expect.objectContaining({ counterErrors: ['refundMissing'] }),
      })
    );
    // the keyed replay later the same day does not page again
    h.sendAlert.mockClear();
    h.money.journalStaleCount.mockResolvedValueOnce(counted(Date.now() - 60 * 60_000));
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).not.toHaveBeenCalled();
  });
  it('an entry the store could not post by itself pages P1 with the order and the reason (row 3361)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    const booksStuck = [{ orderId: 'o1', attempts: 3, code: 'ACCOUNT_MISSING' }];
    h.money.journalRepairSales.mockResolvedValueOnce({
      repaired: [],
      failed: [],
      booksStuck,
    } as never);
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(1);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'books.outbox.stuck',
        context: expect.objectContaining({ orders: booksStuck }),
      })
    );
    expect(h.money.booksAlertsSent).toHaveBeenCalledWith({
      stuckOrderIds: ['o1'],
      trimmedIds: [],
    });
  });
  it('a books alert that was not delivered is not marked as told: the next hourly run sends it again (row 3361)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    // the store reports both until `booksAlertsSent` names them (proved on workerd: books-outbox.test.ts)
    const report = {
      repaired: [],
      failed: [],
      booksStuck: [{ orderId: 'o1', attempts: 3, code: 'ACCOUNT_MISSING' }],
      booksTrimmed: [{ id: 't1', kind: 'refund_journal_clamped', orderId: 'o2', body: 'trimmed' }],
    };
    h.money.journalRepairSales.mockResolvedValueOnce(report as never);
    // `sendAlert` answers 'failed', it does not throw; a throw counts the same
    h.sendAlert.mockResolvedValueOnce('failed').mockRejectedValueOnce(new Error('network'));
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(2);
    expect(h.money.booksAlertsSent).not.toHaveBeenCalled();

    h.money.journalRepairSales.mockResolvedValueOnce(report as never);
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(4);
    expect(h.money.booksAlertsSent).toHaveBeenCalledTimes(1);
    expect(h.money.booksAlertsSent).toHaveBeenCalledWith({
      stuckOrderIds: ['o1'],
      trimmedIds: ['t1'],
    });
  });
  it('a store that posts its own books follows its plan; a store without the switch is not asked (row 3361)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    const seen = (booksPlanOff?: boolean) =>
      h.money.journalRepairSales.mockResolvedValueOnce({
        repaired: [],
        failed: [],
        ...(booksPlanOff === undefined ? {} : { booksPlanOff }),
      } as never);
    const run = () => handleOrderCreatedStuckSweep(step, alarm);
    seen();
    await run();
    expect(h.featureEnabled).not.toHaveBeenCalled();
    h.featureEnabled.mockResolvedValueOnce(false);
    seen(false);
    await run();
    expect(h.featureEnabled).toHaveBeenCalledWith(DO_STORE, 'accounting.basic');
    expect(h.money.booksPlan).toHaveBeenLastCalledWith({ allowed: false });
    seen(true);
    await run();
    expect(h.money.booksPlan).toHaveBeenLastCalledWith({ allowed: true });
    // nothing changed, and a failed look-up: nothing is written
    seen(false);
    await run();
    h.featureEnabled.mockRejectedValueOnce(new Error('platform down'));
    seen(false);
    await run();
    expect(h.money.booksPlan).toHaveBeenCalledTimes(2);
  });
  it('store credit that was never booked pages P1 once a day and repairs nothing (row 3322)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    const counted = (countedAt: number) =>
      ({
        missing: 0,
        storeCreditMissing: { refunds: 2, sample: ['o1:partial:r1', 'o2:partial:r2'] },
        countedAt,
      }) as never;
    h.money.journalStaleCount.mockResolvedValueOnce(counted(Date.now()));
    h.money.journalRefund.mockClear();
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).toHaveBeenCalledTimes(1);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'journal.reconcile.store_credit_missing',
        context: expect.objectContaining({
          count: 2,
          refunds: ['o1:partial:r1', 'o2:partial:r2'],
        }),
      })
    );
    expect(h.money.journalRefund).not.toHaveBeenCalled();
    // row 3466: the repair books store-credit returns since #1606, so the alert sends the person there and says what it leaves
    const { body } = h.sendAlert.mock.calls[0]![0] as unknown as { body: string };
    expect(body).toContain('/admin/accounting/refund-journal-repair');
    expect(body).toContain('given without a return is not booked by it');
    expect(body).not.toContain('Nothing is repaired automatically');
    // the keyed replay later the same day does not page again
    h.sendAlert.mockClear();
    h.money.journalStaleCount.mockResolvedValueOnce(counted(Date.now() - 60 * 60_000));
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).not.toHaveBeenCalled();
  });
  it('paid orders past the window with no entry page P1 journal.reconcile.stale once a day (keyed per UTC day)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.journalStaleCount.mockResolvedValueOnce({ missing: 3, countedAt: Date.now() });
    await handleOrderCreatedStuckSweep(step, alarm);
    const day = new Date().toISOString().slice(0, 10);
    expect(h.money.journalStaleCount).toHaveBeenCalledWith(
      { day, maxAgeHours: 72 },
      `journal-stale:${day}`
    );
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'journal.reconcile.stale',
        context: expect.objectContaining({ count: 3 }),
      })
    );
    // a later tick the same day gets the keyed replay (old countedAt): no second page
    h.sendAlert.mockClear();
    h.money.journalStaleCount.mockResolvedValueOnce({
      missing: 3,
      countedAt: Date.now() - 60 * 60_000,
    });
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).not.toHaveBeenCalled();
  });
  it('COD-RECEIPT-ATOMIC-1: a collected COD order with no receipt is completed on the DO tick (info), one that still fails pages P1', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.codReceiptRepair.mockResolvedValueOnce({
      repaired: [{ orderId: 'o1', orderNumber: 'ORD-1', status: 'issued' }],
      failed: [{ orderId: 'o2', orderNumber: 'ORD-2', status: 'pending', error: 'boom' }],
    });
    const r = await handleOrderCreatedStuckSweep(step, alarm);
    expect(r.codReceiptsRepaired).toBe(1);
    const arg = h.money.codReceiptRepair.mock.calls[0]![0] as unknown as { paidAfterMs: number };
    expect(Date.now() - arg.paidAfterMs).toBeGreaterThanOrEqual(30 * 86_400_000 - 5_000);
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'info', source: 'cod.receipt.repaired' })
    );
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', source: 'cod.receipt.pending' })
    );
  });
  it('COD-RECEIPT-ATOMIC-1: pending receipts older than the repair window keep paging P1 once a day (never silent)', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    h.money.codReceiptStaleCount.mockResolvedValueOnce({ missing: 2, countedAt: Date.now() });
    await handleOrderCreatedStuckSweep(step, alarm);
    const day = new Date().toISOString().slice(0, 10);
    expect(h.money.codReceiptStaleCount).toHaveBeenCalledWith(
      expect.objectContaining({ day }),
      `cod-receipt-stale:${day}`
    );
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        source: 'cod.receipt.stale',
        context: expect.objectContaining({ count: 2 }),
      })
    );
    h.sendAlert.mockClear();
    h.money.codReceiptStaleCount.mockResolvedValueOnce({
      missing: 2,
      countedAt: Date.now() - 60 * 60_000,
    });
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.sendAlert).not.toHaveBeenCalled();
    // The key is per UTC day, so the arguments must be too (prod alert 2026-12-02: arguments built from `now` made the second
    // tick of the day a refused key reuse, "key used for another operation"). Both ticks send the SAME, day-aligned window.
    const [first, second] = h.money.codReceiptStaleCount.mock.calls.slice(-2) as unknown as [
      [{ paidBeforeMs: number; sinceMs: number }, string],
      [{ paidBeforeMs: number; sinceMs: number }, string],
    ];
    expect(second).toEqual(first);
    expect(first[0].paidBeforeMs % 86_400_000).toBe(0);
    expect(first[0].sinceMs % 86_400_000).toBe(0);
  });
  it('nothing missing: no alert; the platform cron tick (no store) never calls the DO', async () => {
    h.doDb.order.findMany.mockResolvedValue([]);
    await handleOrderCreatedStuckSweep(step, alarm);
    expect(h.money.journalRepairSales).toHaveBeenCalledTimes(1);
    expect(h.sendAlert).not.toHaveBeenCalled();
    h.money.journalRepairSales.mockClear();
    await handleOrderCreatedStuckSweep(step, { data: {} }).catch(() => undefined);
    expect(h.money.journalRepairSales).not.toHaveBeenCalled();
  });
});

describe('payment-reconcile-sweep on a DO store', () => {
  it('alerts once and records the reconciliation row through the DO op', async () => {
    h.doDb.payment.findMany.mockResolvedValue([
      {
        id: 'p1',
        orderId: 'o1',
        provider: 'paymob',
        amount: 5000,
        currency: 'EGP',
        order: { storeId: DO_STORE },
      },
    ]);
    h.doDb.paymentEvent.findMany.mockResolvedValue([]);
    const r = await handlePaymentReconcileSweep(step, alarm);
    expect(r).toEqual({ scanned: 1, alerted: 1 });
    expect(h.money.paymentEventRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'p1',
        orderId: 'o1',
        eventType: 'reconciliation',
        details: { reason: 'completed_payment_on_cancelled_order' },
      })
    );
  });
  it('does not alert again once the marker row exists (alert-once)', async () => {
    h.doDb.payment.findMany.mockResolvedValue([
      {
        id: 'p1',
        orderId: 'o1',
        provider: 'paymob',
        amount: 1,
        currency: 'EGP',
        order: { storeId: DO_STORE },
      },
    ]);
    h.doDb.paymentEvent.findMany.mockResolvedValue([
      { details: { reason: 'completed_payment_on_cancelled_order' } },
    ]);
    const r = await handlePaymentReconcileSweep(step, alarm);
    expect(r.alerted).toBe(0);
    expect(h.money.paymentEventRecord).not.toHaveBeenCalled();
  });
});

describe('payment-webhook-process on a DO store (C1)', () => {
  const row = (status: string) => ({
    id: 'wh1',
    status,
    provider: 'paymob',
    payload: { a: 1 },
    signature: 'sig',
    rawBody: '{"a":1}',
    storeId: DO_STORE,
    idempotencyKey: 'k1',
  });
  const run = () =>
    (
      paymentWebhookProcess as unknown as {
        handler: (a: unknown) => Promise<unknown>;
      }
    ).handler({
      event: { name: 'payment/webhook.received', data: { webhookEventId: 'wh1' } },
      step,
    });

  it('applies the delivery through PaymentService (the DO paymentWebhook) and never reads or stamps Postgres', async () => {
    h.inbox.get.mockResolvedValue(row('received'));
    await run(); // the prisma / runInTenantContext mocks THROW if Postgres is reached
    expect(h.handleWebhook).toHaveBeenCalledWith('paymob', { a: 1 }, 'sig', DO_STORE, '{"a":1}');
    expect(h.inbox.update).toHaveBeenCalledWith(
      'wh1',
      expect.objectContaining({ status: 'processed' })
    );
  });

  it('a second delivery of the same inbox row (already processed) applies nothing: it runs once', async () => {
    h.inbox.get.mockResolvedValue(row('received'));
    await run();
    h.inbox.get.mockResolvedValue(row('processed'));
    await run();
    expect(h.handleWebhook).toHaveBeenCalledTimes(1);
  });

  it('an external fact the DO records but cannot apply is not turned into a failure of the job', async () => {
    h.inbox.get.mockResolvedValue(row('received'));
    h.handleWebhook.mockResolvedValueOnce({ success: true, orderId: undefined } as never);
    await expect(run()).resolves.toBeUndefined();
    expect(h.inbox.update).toHaveBeenCalledWith(
      'wh1',
      expect.objectContaining({ status: 'processed' })
    );
  });
});

type Handler = { handler: (a: unknown) => Promise<unknown> };
describe('accounting jobs on a DO store', () => {
  it('order/created posts the sale through the DO journalSale, with no Postgres transaction', async () => {
    await (accountingPostOrderJournal as unknown as Handler).handler({
      event: { name: 'order/created', data: { orderId: 'o1', storeId: DO_STORE } },
      step,
    });
    // the sale posts with the courier-receipt apply deferred, then a second call applies it after the pre-sale refund replay
    expect(h.money.journalSale).toHaveBeenNthCalledWith(1, { orderId: 'o1', deferCodApply: true });
    expect(h.money.journalSale).toHaveBeenNthCalledWith(2, { orderId: 'o1' });
  });
  it('a failed courier-receipt apply is logged and sent to Sentry, the sale stays posted', async () => {
    h.money.journalSale.mockResolvedValueOnce({ posted: true, entries: 2 }).mockResolvedValueOnce({
      posted: true,
      entries: 0,
      codReceiptApplyError: 'ACCOUNT_NOT_FOUND',
    });
    await expect(
      (accountingPostOrderJournal as unknown as Handler).handler({
        event: { name: 'order/created', data: { orderId: 'o1', storeId: DO_STORE } },
        step,
      })
    ).resolves.toMatchObject({ posted: true });
    expect(SentryService.captureMessage).toHaveBeenCalledWith(
      'courier receipt apply failed',
      'error',
      expect.objectContaining({ tags: expect.objectContaining({ code: 'ACCOUNT_NOT_FOUND' }) })
    );
  });
  it('order/refunded reverses through the DO journalRefund', async () => {
    await (accountingPostRefundJournal as unknown as Handler).handler({
      event: { name: 'order/refunded', data: { orderId: 'o1', storeId: DO_STORE } },
      step,
    });
    expect(h.money.journalRefund).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'o1' }));
  });
  it('the expense, PO-receive and stock-adjustment journals post through the DO ops', async () => {
    const run = (job: unknown, name: string, data: Record<string, unknown>) =>
      (job as Handler).handler({ event: { name, data: { storeId: DO_STORE, ...data } }, step });
    await run(accountingPostExpenseJournal, 'accounting/expense-posted', { expenseId: 'e1' });
    await run(accountingPostPoReceiveJournal, 'stock/po-received', {
      poId: 'po1',
      clearedBackorders: [],
    });
    await run(accountingPostStockAdjustmentJournal, 'stock/adjustment-posted', {
      adjustmentId: 'a1',
    });
    expect(h.money.journalExpense).toHaveBeenCalledWith({ expenseId: 'e1' });
    expect(h.money.journalPoReceive).toHaveBeenCalledWith({ poId: 'po1', clearedBackorders: [] });
    expect(h.money.journalStockAdjustment).toHaveBeenCalledWith({ adjustmentId: 'a1' });
  });
  it('the daily close reads the DO trial balance and alerts P0 only on drift', async () => {
    const run = () => (accountingDailyClose as unknown as Handler).handler({ event: alarm, step });
    expect(await run()).toEqual({ stores: 1, drifts: 0 });
    h.money.trialBalance.mockResolvedValueOnce({ debit: 120, credit: 100 });
    expect(await run()).toEqual({ stores: 1, drifts: 1 });
    expect(h.sendAlert).toHaveBeenCalledWith(expect.objectContaining({ level: 'p0' }));
  });
  it('the daily close pages P1 only for a NEW or CHANGED refund overshoot (unchanged = no page) and survives a failing sweep or alert', async () => {
    const run = () => (accountingDailyClose as unknown as Handler).handler({ event: alarm, step });
    const finding = (over: number) => ({
      orderId: 'o1',
      orderNumber: '1001',
      level: 'payment',
      overMinor: over,
      chargedMinor: 5000,
      refundedMinor: 5000 + over,
    });
    const pages = () =>
      h.sendAlert.mock.calls.filter(
        c => (c[0] as { source?: string }).source === 'cron.refund-overcharge'
      ).length;
    h.sendAlert.mockClear();
    await run();
    expect(h.money.refundOverchargeSweep).toHaveBeenCalled();
    expect(pages()).toBe(0); // nothing found: no page
    // night 1: new overshoot pages once; night 2: the DO reports it unchanged (empty `changed`): no page
    h.money.refundOverchargeSweep.mockResolvedValueOnce({
      scanned: 1,
      found: 1,
      unchanged: 0,
      changed: [finding(700)],
      errors: [],
      capped: false,
    });
    await run();
    expect(pages()).toBe(1);
    h.money.refundOverchargeSweep.mockResolvedValueOnce({
      scanned: 1,
      found: 1,
      unchanged: 1,
      changed: [],
      errors: [],
      capped: false,
    });
    await run();
    expect(pages()).toBe(1);
    // night 3: the amount changed: second page
    h.money.refundOverchargeSweep.mockResolvedValueOnce({
      scanned: 1,
      found: 1,
      unchanged: 0,
      changed: [finding(900)],
      errors: [],
      capped: false,
    });
    await run();
    expect(pages()).toBe(2);
    expect(h.sendAlert).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: 'p1', source: 'cron.refund-overcharge' })
    );
    // a throwing sweep and a throwing alert never fail the close
    h.money.refundOverchargeSweep.mockRejectedValueOnce(new Error('boom'));
    await expect(run()).resolves.toEqual({ stores: 1, drifts: 0 });
    h.money.refundOverchargeSweep.mockResolvedValueOnce({
      scanned: 1,
      found: 1,
      unchanged: 0,
      changed: [finding(100)],
      errors: [],
      capped: false,
    });
    h.sendAlert.mockRejectedValueOnce(new Error('telegram down'));
    await expect(run()).resolves.toEqual({ stores: 1, drifts: 0 });
  });
  it('a page that was not delivered is sent again without running the sweep again', async () => {
    h.sendAlert.mockClear();
    h.money.refundOverchargeSweep.mockClear();
    h.money.refundOverchargeSweep.mockResolvedValueOnce({
      scanned: 12,
      found: 12,
      unchanged: 0,
      changed: Array.from({ length: 12 }, (_, i) => ({
        orderId: `o${i}`,
        orderNumber: `10${i}`,
        level: 'payment',
        overMinor: 700,
        chargedMinor: 18_000,
        refundedMinor: 18_700,
      })),
      errors: [],
      capped: false,
    });
    h.sendAlert.mockResolvedValueOnce('failed' as never);
    // the job runner: a step that throws is run again, a finished step is not
    const retrying = {
      ...step,
      run: async (_id: string, fn: () => Promise<unknown>) => fn().catch(() => fn()),
    };
    await (accountingDailyClose as unknown as Handler).handler({ event: alarm, step: retrying });
    const pages = h.sendAlert.mock.calls
      .map(c => c[0] as { source?: string; body: string })
      .filter(a => a.source === 'cron.refund-overcharge');
    expect(pages).toHaveLength(2);
    expect(pages[1].body).toContain('12 order(s)');
    expect(pages[1].body).toContain('refunded EGP 187 on EGP 180 charged, EGP 7 over');
    expect(pages[1].body).toContain('and 2 more');
    expect(h.money.refundOverchargeSweep).toHaveBeenCalledTimes(1);
  });
  it('a failed or errored refund sweep is named in ONE incomplete alert (unknown is not empty); a capped one is not', async () => {
    const run = () => (accountingDailyClose as unknown as Handler).handler({ event: alarm, step });
    const incompleteAlerts = () =>
      h.sendAlert.mock.calls.filter(
        c => (c[0] as { title?: string }).title === 'Refund over-charge sweep incomplete'
      );
    const done = (extra: Partial<{ errors: string[]; capped: boolean }>) => ({
      scanned: 1,
      found: 0,
      unchanged: 0,
      changed: [],
      errors: [],
      capped: false,
      ...extra,
    });
    h.sendAlert.mockClear();
    await run();
    expect(incompleteAlerts()).toHaveLength(0); // a clean sweep says nothing
    h.money.refundOverchargeSweep.mockResolvedValueOnce(done({ capped: true }));
    await run();
    expect(incompleteAlerts()).toHaveLength(0); // capped resumes tomorrow from its cursor: not an alert
    h.money.refundOverchargeSweep.mockResolvedValueOnce(done({ errors: ['o1: corrupt row'] }));
    await run();
    expect(incompleteAlerts()).toHaveLength(1);
    expect(incompleteAlerts()[0][0]).toMatchObject({
      level: 'info',
      scope: 'platform',
      body: expect.stringContaining(DO_STORE),
    });
    h.money.refundOverchargeSweep.mockRejectedValueOnce(new Error('boom'));
    await expect(run()).resolves.toEqual({ stores: 1, drifts: 0 });
    expect(incompleteAlerts()).toHaveLength(2); // a thrown sweep is incomplete too, still ONE alert per night
    h.money.refundOverchargeSweep.mockResolvedValueOnce(done({ errors: ['x'] }));
    h.sendAlert.mockRejectedValueOnce(new Error('telegram down'));
    await expect(run()).resolves.toEqual({ stores: 1, drifts: 0 }); // a failing alert never fails the close
  });
  it('the daily close re-posts courier remittance lines per DO store and alerts P1 for lines still not in the ledger', async () => {
    const run = () => (accountingDailyClose as unknown as Handler).handler({ event: alarm, step });
    h.sendAlert.mockClear();
    await run();
    expect(h.stock.repostCodRemittances).toHaveBeenCalled();
    expect(h.sendAlert).not.toHaveBeenCalled();
    h.stock.repostCodRemittances.mockResolvedValueOnce({
      entries: 0,
      lines: 0,
      stillPending: 2,
      skipped: ['post_failed'],
      courierPayable: [],
      courierPayableChanged: [],
      beforeCutover: [],
      beforeCutoverChanged: false,
    });
    await run();
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', source: 'cron.cod-remittance-repost' })
    );
  });
  it('the daily close sweeps courier receipts parked on 2170 per DO store, alerting only on a failure or a change', async () => {
    const run = () => (accountingDailyClose as unknown as Handler).handler({ event: alarm, step });
    h.sendAlert.mockClear();
    await run();
    expect(h.stock.sweepCodUnappliedReceipts).toHaveBeenCalled();
    expect(h.sendAlert).not.toHaveBeenCalled();
    h.stock.sweepCodUnappliedReceipts.mockResolvedValueOnce({
      applied: 0,
      orders: 0,
      failed: [{ orderId: 'o1', code: 'JOURNAL_NOT_FOUND' }],
      parked: 2000,
      parkedChanged: true,
    });
    await run();
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', source: 'cron.cod-parked-receipts' })
    );
    expect(h.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'info', source: 'cron.cod-parked-receipts' })
    );
  });
});

describe('wa-store-events: the erasure step runs for a DO store', () => {
  it('account/erased reads the link row from the DO and sends customer.erased', async () => {
    h.doDb.storeWhatsAppLink.findUnique.mockResolvedValue({ storeId: DO_STORE });
    const n = await emitStoreEventsFor({
      name: 'account/erased',
      data: { storeId: DO_STORE, buyerKey: 'bk1' },
    });
    expect(n).toBe(1);
    expect(h.sendStoreEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        type: 'customer.erased',
        storeId: DO_STORE,
        data: { buyerKey: 'bk1' },
      }),
    ]);
  });
  it('a store with no link row sends nothing', async () => {
    h.doDb.storeWhatsAppLink.findUnique.mockResolvedValue(null);
    expect(
      await emitStoreEventsFor({
        name: 'account/erased',
        data: { storeId: DO_STORE, buyerKey: 'bk1' },
      })
    ).toBe(0);
    expect(h.sendStoreEvents).not.toHaveBeenCalled();
  });
});

describe('order-created-fanout on a DO store', () => {
  const orderRow = {
    id: 'o1',
    orderNumber: '1001',
    customerId: null,
    locale: 'ar',
    paymentStatus: 'unpaid',
    currency: 'EGP',
    total: 1000,
    subtotal: 1000,
    shippingAddress: { firstName: 'A', lastName: 'B', email: 'a@example.test', phone: '0100' },
    items: [],
    appliedPromotion: null,
  };
  const fire = () =>
    (orderCreated as unknown as Handler).handler({
      event: {
        name: 'order/created',
        data: { orderId: 'o1', storeId: DO_STORE, paymentMethod: 'cod' },
      },
      step,
    });
  it('claims in the DO and sends the confirmation once; a second delivery sends nothing (double-fire)', async () => {
    h.doDb.order.findUnique.mockResolvedValue(orderRow);
    h.money.orderNotifyClaim.mockResolvedValueOnce({ claimed: true });
    await fire();
    expect(h.sendConfirmation).toHaveBeenCalledTimes(1);
    h.money.orderNotifyClaim.mockResolvedValueOnce({ claimed: false });
    await fire();
    expect(h.sendConfirmation).toHaveBeenCalledTimes(1);
  });
  it('the SMS / push total of an 18000 piastre order reads 180 pounds', async () => {
    const dispatch = vi.mocked(notificationDispatcher.dispatch);
    dispatch.mockClear();
    h.doDb.order.findUnique.mockResolvedValue({ ...orderRow, total: 18_000 });
    h.money.orderNotifyClaim.mockResolvedValueOnce({ claimed: true });
    await fire();
    const [, event, data] = dispatch.mock.calls[0]!;
    expect(event).toBe('order_confirmed');
    expect(renderSmsTemplate(SMS_TEMPLATES.order_confirmed.ar, data, 'ar')).toContain(
      'الإجمالي: 180 ج.م.'
    );
    expect(renderSmsTemplate(SMS_TEMPLATES.order_confirmed.en, data, 'en')).toContain(
      'Total: 180 EGP.'
    );
  });
});

describe('order-status-changed-fanout on a DO store', () => {
  const row = {
    id: 'o1',
    orderNumber: '1001',
    customerId: null,
    locale: 'ar',
    total: 1000,
    currency: 'EGP',
    // a guest order: the address typed at checkout is the only copy of the email (no customer row)
    shippingAddress: { firstName: 'A', lastName: 'B', phone: '0100', email: 'guest@example.com' },
    items: [],
  };
  it('claims and completes the transition in the DO, sends the shipped mail once; a second delivery does nothing', async () => {
    h.doDb.order.findUnique.mockResolvedValue(row);
    h.money.statusFanoutClaim.mockResolvedValueOnce({ claimed: true });
    await handleOrderStatusChanged('o1', DO_STORE, 'shipped', false, step);
    expect(h.sendShipped).toHaveBeenCalledTimes(1);
    expect(h.money.statusFanoutComplete).toHaveBeenCalledWith({ orderId: 'o1', status: 'shipped' });
    h.money.statusFanoutClaim.mockResolvedValueOnce({ claimed: false });
    const r = await handleOrderStatusChanged('o1', DO_STORE, 'shipped', false, step);
    expect(r).toMatchObject({ skipped: 'already-claimed' });
    expect(h.sendShipped).toHaveBeenCalledTimes(1);
  });
});

describe('order-refunded-fanout on a DO store', () => {
  const row = {
    id: 'o1',
    orderNumber: '1001',
    customerId: null,
    status: 'refunded',
    paymentStatus: 'refunded',
    locale: 'ar',
    total: 1000,
    currency: 'EGP',
    couponCode: null,
    walletAmount: 0,
    createdAt: new Date(),
    shippingAddress: { firstName: 'A', lastName: 'B', phone: '0100', email: 'a@example.test' },
    items: [{ productId: 'p1', variantId: null }],
    payments: [{ provider: 'paymob', status: 'refunded', refundedAmount: 1000, metadata: {} }],
  };
  beforeEach(() => void h.doDb.paymentEvent.findMany.mockResolvedValue([]));
  it('does the fiscal credit, notifies once through the DO claim, reconciles the warehouse and stamps completion - and touches no stock itself', async () => {
    h.doDb.order.findUnique.mockResolvedValue(row);
    await handleOrderRefunded('o1', DO_STORE, true, true, step);
    expect(h.money.fiscalRefund).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'o1', refundRef: 'order:o1:full', amount: 'refunded' })
    );
    expect(h.money.refundNotifyClaim).toHaveBeenCalledWith({ orderId: 'o1' });
    expect(h.sendRefunded).toHaveBeenCalledTimes(1);
    expect(h.reconcileSku).toHaveBeenCalledWith(DO_STORE, 'p1', null);
    expect(h.money.reversalClaim).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'o1' }));
  });
  it('a second delivery: the DO claim hands out no channel, so nothing is sent twice', async () => {
    h.doDb.order.findUnique.mockResolvedValue(row);
    h.money.refundNotifyClaim.mockResolvedValueOnce({ channels: [] });
    await handleOrderRefunded('o1', DO_STORE, true, true, step);
    expect(h.sendRefunded).not.toHaveBeenCalled();
  });
  it('every line returned in cash with the shipping kept: the shopper is told the goods, not the order total, and the wallet part', async () => {
    h.doDb.order.findUnique.mockResolvedValue({
      ...row,
      status: 'delivered',
      paymentStatus: 'paid',
      total: 18000,
      payments: [{ provider: 'cod', status: 'completed', refundedAmount: 0, metadata: {} }],
    });
    h.money.analyticsReturnMoney.mockResolvedValueOnce({
      returns: {
        r1: { completed: true, method: 'cash', everyLine: true, outside: 9000, wallet: 3000 },
      },
      orderWalletBack: 3000,
    } as never);
    await handleOrderRefunded('o1', DO_STORE, true, true, step);
    const sent = (h.sendRefunded.mock.calls as unknown[][])[0][1] as OrderRefundEmailData;
    expect(sent).toMatchObject({ refundAmount: 12000, walletAmount: 3000, paidByShop: true });
    for (const lang of ['en', 'ar'] as const) {
      const text = orderRefundedTemplate[lang](sent);
      for (const amount of ['120', '90', '30']) expect(text).toContain(amount);
      expect(text).not.toMatch(/payment provider|طريقة الدفع/);
    }
  });
  it('a whole card refund of a part-wallet order names the card and the wallet part together', async () => {
    h.doDb.order.findUnique.mockResolvedValue({
      ...row,
      total: 18000,
      payments: [{ provider: 'paymob', status: 'refunded', refundedAmount: 15000, metadata: {} }],
    });
    h.money.analyticsReturnMoney.mockResolvedValueOnce({ returns: {}, orderWalletBack: 3000 });
    await handleOrderRefunded('o1', DO_STORE, true, true, step);
    const sent = (h.sendRefunded.mock.calls as unknown[][])[0][1] as OrderRefundEmailData;
    expect(sent).toMatchObject({ refundAmount: 18000, walletAmount: 3000, paidByShop: false });
    expect(orderRefundedTemplate.en(sent)).toContain('payment provider');
  });
  it('a cancelled order whose reversal never finished is finished by the idempotent DO cancel', async () => {
    h.doDb.order.findUnique.mockResolvedValue({
      ...row,
      status: 'cancelled',
      paymentStatus: 'unpaid',
      payments: [],
    });
    await handleOrderRefunded('o1', DO_STORE, true, false, step);
    expect(h.money.cancel).toHaveBeenCalledWith({ orderId: 'o1', restoreInventory: true });
  });
});

describe('a typed-in order (no language of its own) is told in the right language: mail, SMS and push', () => {
  const buyer = (language: string | null) => ({
    id: 'u1',
    email: 'mona@example.test',
    firstName: 'Mona',
    lastName: 'A',
    phone: '0100',
    status: 'active',
    deletedAt: null,
    language,
  });
  const base = {
    id: 'o1',
    orderNumber: '1001',
    customerId: 'u1',
    locale: null,
    status: 'refunded',
    paymentStatus: 'refunded',
    total: 1000,
    subtotal: 1000,
    currency: 'EGP',
    couponCode: null,
    walletAmount: 0,
    createdAt: new Date(),
    shippingAddress: { firstName: 'A', lastName: 'B', phone: '0100' },
    items: [],
    appliedPromotion: null,
    payments: [{ provider: 'paymob', status: 'refunded', refundedAmount: 1000, metadata: {} }],
  };
  const cases = [
    ['an Arabic account', 'ar', 'ar'],
    ['an old account holding a never-chosen English: the shop default', 'en', undefined],
  ] as const;

  it.each(cases)('order confirmation, %s', async (_n, account, expected) => {
    const dispatch = vi.mocked(notificationDispatcher.dispatch);
    dispatch.mockClear();
    h.userRow = buyer(account);
    h.doDb.order.findUnique.mockResolvedValue({ ...base, paymentStatus: 'unpaid' });
    h.money.orderNotifyClaim.mockResolvedValueOnce({ claimed: true });
    await (orderCreated as unknown as Handler).handler({
      event: {
        name: 'order/created',
        data: { orderId: 'o1', storeId: DO_STORE, paymentMethod: 'cod' },
      },
      step,
    });
    expect(h.sendConfirmation.mock.calls[0]![2]).toBe(expected);
    expect((dispatch.mock.calls[0]![2] as { locale?: string }).locale).toBe(expected);
  });

  // A phone order gets its first confirmation when the merchant marks it paid: a hand-made payment (cash, bank transfer) carries
  // the cash on delivery provider, but nothing is left to collect and the shopper has nothing to confirm.
  it.each([
    ['still to be collected', 'unpaid', true],
    ['already paid', 'paid', false],
  ])(
    'order confirmation, cash on delivery %s: asks to confirm = %s',
    async (_n, paymentStatus, asks) => {
      h.userRow = buyer('ar');
      h.doDb.order.findUnique.mockResolvedValue({ ...base, status: 'confirmed', paymentStatus });
      h.money.orderNotifyClaim.mockResolvedValueOnce({ claimed: true });
      await (orderCreated as unknown as Handler).handler({
        event: {
          name: 'order/created',
          data: { orderId: 'o1', storeId: DO_STORE, paymentMethod: 'cod' },
        },
        step,
      });
      expect((h.sendConfirmation.mock.calls[0]![1] as { isCod?: boolean }).isCod).toBe(asks);
      // The money is in: the shopper also gets the one "payment received" mail (PAID-MAIL-ONCE-1222).
      expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(paymentStatus === 'paid' ? 1 : 0);
    }
  );

  it.each(cases)('order shipped, %s', async (_n, account, expected) => {
    const dispatch = vi.mocked(notificationDispatcher.dispatch);
    dispatch.mockClear();
    h.userRow = buyer(account);
    h.doDb.order.findUnique.mockResolvedValue({ ...base, status: 'shipped' });
    h.money.statusFanoutClaim.mockResolvedValueOnce({ claimed: true });
    await handleOrderStatusChanged('o1', DO_STORE, 'shipped', false, step);
    expect(h.sendShipped.mock.calls[0]![2]).toBe(expected);
    expect((dispatch.mock.calls[0]![2] as { locale?: string }).locale).toBe(expected);
  });

  it.each(cases)('order refunded, %s', async (_n, account, expected) => {
    h.userRow = buyer(account);
    h.doDb.paymentEvent.findMany.mockResolvedValue([]);
    h.doDb.order.findUnique.mockResolvedValue(base);
    await handleOrderRefunded('o1', DO_STORE, true, true, step);
    expect(h.sendRefunded.mock.calls[0]![2]).toBe(expected);
  });

  it("the order's own language wins over the account", async () => {
    h.userRow = buyer('ar');
    h.doDb.order.findUnique.mockResolvedValue({ ...base, status: 'shipped', locale: 'en' });
    h.money.statusFanoutClaim.mockResolvedValueOnce({ claimed: true });
    await handleOrderStatusChanged('o1', DO_STORE, 'shipped', false, step);
    expect(h.sendShipped.mock.calls[0]![2]).toBe('en');
  });
});

describe('shipment-create on a DO store', () => {
  it('books through the carrier service with no Postgres transaction', async () => {
    const r = await bookShipment({ storeId: DO_STORE, orderId: 'o1' });
    expect(r).toEqual({ shipmentId: 'sh1', status: 'created' });
    expect(h.createShipment).toHaveBeenCalledWith(DO_STORE, 'o1', 'bosta');
  });
});

describe('warehouse reconcile on a DO store', () => {
  it("the sweep's alarm finds the store with warehouses in its DO and reconciles through the DO stock op", async () => {
    h.doDb.warehouse.findFirst.mockResolvedValue({ storeId: DO_STORE });
    const r = await sweepAllWarehouseStores(step, alarm);
    expect(r).toMatchObject({ storesTotal: 1, storesSwept: 1, totalSkusReconciled: 3 });
    expect(h.stock.reconcileWarehouseAll).toHaveBeenCalledWith({ limit: 500, afterKey: null });
  });
  it('a store with no warehouse is not swept', async () => {
    h.doDb.warehouse.findFirst.mockResolvedValue(null);
    expect(await sweepAllWarehouseStores(step, alarm)).toMatchObject({ storesTotal: 0 });
    expect(h.stock.reconcileWarehouseAll).not.toHaveBeenCalled();
  });
});

describe('wa-plan-sync on a DO store', () => {
  it('its alarm finds the linked DO store and sends the plan state and the standing (STORE-STANDING-1), with no Postgres', async () => {
    h.doDb.storeWhatsAppLink.findUnique.mockResolvedValue({ storeId: DO_STORE });
    h.doDb.storeWhatsAppConsent.findMany.mockResolvedValue([]);
    const r = (await (waPlanSync as unknown as Handler).handler({ event: alarm, step })) as {
      sent: number;
    };
    expect(r.sent).toBe(2);
    expect(h.sendStoreEvents).toHaveBeenCalledTimes(2);
  });
  it('a store with no link row is idle', async () => {
    h.doDb.storeWhatsAppLink.findUnique.mockResolvedValue(null);
    expect(await (waPlanSync as unknown as Handler).handler({ event: alarm, step })).toEqual({
      sent: 0,
    });
  });
});

describe('the ported jobs reach their store only through the DO-aware clients', () => {
  const read = (f: string) => readFileSync(`apps/api/src/lib/inngest/functions/${f}`, 'utf8');
  it('sweeps list stores with sweepStoresDb / acrossStoresDb, not the raw cross-store helpers', () => {
    for (const f of [
      'order-created-stuck-sweep.ts',
      'payment-reconcile-sweep.ts',
      'payment-abandonment-sweep.ts',
      'refund-reversal-stuck-sweep.ts',
      'refund-claim-stuck-sweep.ts',
      'order-auto-cancel-unpaid.ts',
      'instapay-expiry.ts',
    ]) {
      const src = read(f);
      expect(src, f).not.toMatch(
        /import[^;]*\b(sweepAcrossStores|acrossStoresFlat|acrossStores)\b[^;]*;/
      );
      expect(src, f).toMatch(/sweepStoresDb|acrossStoresDb/);
    }
  });
});
