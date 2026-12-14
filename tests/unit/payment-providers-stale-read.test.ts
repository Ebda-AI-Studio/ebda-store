/**
 * A provider read that started before clearCache must not cache what it built (#1426 review).
 *
 * The merchant saves new gateway settings while a read of the old ones is still running. clearCache drops the flight, so
 * the next caller starts a fresh read. If the old read finishes last it used to overwrite the fresh entry, and checkout
 * served the old providers for the full 5-minute window.
 *
 * Mutation check: dropping the generation test before cache.set in initializeProviders makes the old read win, and the
 * default provider below comes back as 'paymob' instead of null.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  paymentCreate: vi.fn(),
  orderFindFirst: vi.fn(),
  paymentConfigFindMany: vi.fn(),
  providerCreatePayment: vi.fn(),
  orphanAlert: vi.fn(async () => undefined),
  recordPaymentEvent: vi.fn(async () => undefined),
}));

vi.mock('@ebda/database', () => ({
  prisma: {
    payment: {
      create: (...a: unknown[]) => h.paymentCreate(...a),
      count: async () => 0,
    },
    order: { findFirst: (...a: unknown[]) => h.orderFindFirst(...a) },
    paymentConfig: { findMany: (...a: unknown[]) => h.paymentConfigFindMany(...a) },
    providerActivationRequest: { findMany: async () => [] },
  },
  Prisma: {},
  runInTenantContext: (_s: unknown, fn: () => Promise<unknown>) => fn(),
  withStore: (_s: unknown, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/config', () => ({ config: { paymentTestMode: true } }));
vi.mock('@api/services/encryption.service', () => ({
  encryption: { decrypt: (v: string) => v, encrypt: (v: string) => v },
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: {},
  assertValidTransition: () => undefined,
}));
vi.mock('@api/services/socket.service', () => ({ socketService: {} }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('@api/services/onesignal.service', () => ({ OneSignalService: {} }));
vi.mock('@api/services/redis.service', () => ({ redis: {} }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn() }));
vi.mock('@api/services/payment-event.service', () => ({
  recordPaymentEvent: (...a: unknown[]) => h.recordPaymentEvent(...(a as [])),
}));
vi.mock('@api/lib/public-cache', () => ({ invalidateCustomersCache: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/payment-providers/orphaned-invoice-alert', () => ({
  alertOrphanedProviderInvoice: (...a: unknown[]) => h.orphanAlert(...(a as [])),
}));
// The Egyptian gateways are v2 adapters behind `V2ProviderBridge`; this test drives the v1 face the
// factory uses, so the bridge is replaced by a stub provider named after the adapter it wraps.
vi.mock('@api/services/payment-providers/v2-bridge', () => ({
  V2ProviderBridge: class {
    name: string;
    constructor(adapter: { name: string }) {
      this.name = adapter.name;
    }
    initialize = () => undefined;
    createPayment = (...a: unknown[]) => h.providerCreatePayment(...a);
  },
}));

import { PaymentService } from '@api/services/payment-providers/payment.factory';

const STORE_ID = 'store-stale-read';
const paymobRow = {
  provider: 'paymob',
  apiKey: 'k',
  secretKey: null,
  merchantId: null,
  webhookSecret: null,
  testMode: true,
  isEnabled: true,
  isDefault: true,
  displayName: null,
  displayNameAr: null,
  supportedMethods: ['card'],
  supportedCurrencies: ['EGP'],
  fixedFee: 0,
  percentageFee: 0,
};

const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  PaymentService.clearCache(STORE_ID);
  h.paymentConfigFindMany.mockReset();
});

describe('payment providers: a read that began before clearCache', () => {
  it('does not overwrite the fresh read that began after it', async () => {
    let finishOld!: (rows: unknown[]) => void;
    h.paymentConfigFindMany
      .mockImplementationOnce(() => new Promise(r => (finishOld = r)))
      .mockImplementationOnce(async () => []);

    const oldRead = PaymentService.getDefaultProvider(STORE_ID);
    await flush();
    expect(h.paymentConfigFindMany).toHaveBeenCalledTimes(1);

    // the merchant turns Paymob off
    PaymentService.clearCache(STORE_ID);
    await expect(PaymentService.getDefaultProvider(STORE_ID)).resolves.toBeNull();

    // the old read finishes last: its own caller still gets its answer, but the cache keeps the fresh one
    finishOld([paymobRow]);
    await expect(oldRead).resolves.toBe('paymob');

    await expect(PaymentService.getDefaultProvider(STORE_ID)).resolves.toBeNull();
    expect(h.paymentConfigFindMany).toHaveBeenCalledTimes(2);
  });

  it('still caches a read that no clear interrupted', async () => {
    h.paymentConfigFindMany.mockResolvedValue([paymobRow]);
    await expect(PaymentService.getDefaultProvider(STORE_ID)).resolves.toBe('paymob');
    await expect(PaymentService.getDefaultProvider(STORE_ID)).resolves.toBe('paymob');
    expect(h.paymentConfigFindMany).toHaveBeenCalledTimes(1);
  });

  it("a clear for another store does not stop this store's read from caching", async () => {
    let finish!: (rows: unknown[]) => void;
    h.paymentConfigFindMany.mockImplementationOnce(() => new Promise(r => (finish = r)));
    const read = PaymentService.getDefaultProvider(STORE_ID);
    await flush();
    PaymentService.clearCache('another-store');
    finish([paymobRow]);
    await expect(read).resolves.toBe('paymob');
    await expect(PaymentService.getDefaultProvider(STORE_ID)).resolves.toBe('paymob');
    expect(h.paymentConfigFindMany).toHaveBeenCalledTimes(1);
  });
});
