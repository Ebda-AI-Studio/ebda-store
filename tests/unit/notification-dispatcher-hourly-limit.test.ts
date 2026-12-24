/**
 * Register 3997: a reminder refused by the hourly limit is tried again every 30 minutes. A limit whose hour restarts on
 * each refused try never ends while such retries keep coming, and it is shared with the order messages. The REAL redis
 * service counts here (over a small clocked client), so the way the limit expires is what is under test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ enqueue: vi.fn(async (_m: { event: string }) => undefined) }));

vi.mock('@ebda/database', () => {
  const db = { store: { findUnique: async () => ({ slug: 's1', domain: null }) } };
  return { prisma: db, withStore: async (_id: string, fn: (tx: unknown) => unknown) => fn(db) };
});
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async () => ({ backend: 'pg', db: {} }),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async (_s: string, f: string) => f === 'sms' },
}));
vi.mock('@api/services/notification-config.service', () => ({
  notificationConfigService: {
    getConfig: async () => ({ enabled: true, credentials: { apiKey: 'k' } }),
  },
}));
vi.mock('@api/services/sms-queue.service', () => ({ smsQueue: { enqueue: h.enqueue } }));
vi.mock('@api/services/push.service', () => ({ pushService: { sendToStore: vi.fn() } }));
vi.mock('@api/services/sms-consent.service', () => ({
  SmsConsentService: { findActiveForPhone: async () => ({ id: 'c1' }) },
}));
vi.mock('@api/lib/sms-consent', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/sms-consent')>()),
  signSmsOptOutToken: () => 'tok',
}));
vi.mock('@api/lib/store-operational', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/store-operational')>()),
  storeMayMessageCustomers: async () => true,
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/config', () => ({ config: { webUrl: 'https://ebda.app' } }));

import { redis } from '@api/services/redis.service';
import { notificationDispatcher } from '@api/services/notification-dispatcher.service';

const MINUTE = 60 * 1000;

/** The counter commands the two limit styles use, with key expiry on the (faked) clock. */
function clockedClient() {
  const keys = new Map<string, { n: number; expiresAt: number | null }>();
  const live = (k: string) => {
    const e = keys.get(k);
    if (e && e.expiresAt !== null && e.expiresAt <= Date.now()) keys.delete(k);
    return keys.get(k);
  };
  const incr = (k: string) => {
    const e = live(k) ?? { n: 0, expiresAt: null };
    keys.set(k, e);
    return ++e.n;
  };
  const expire = (k: string, seconds: number) => {
    const e = live(k);
    if (e) e.expiresAt = Date.now() + seconds * 1000;
    return 1;
  };
  return {
    incr: async (k: string) => incr(k),
    expire: async (k: string, s: number) => expire(k, s),
    ttl: async (k: string) => {
      const e = live(k);
      if (!e) return -2;
      return e.expiresAt === null ? -1 : Math.ceil((e.expiresAt - Date.now()) / 1000);
    },
    multi: () => {
      const ops: Array<() => number> = [];
      const chain = {
        incr: (k: string) => (ops.push(() => incr(k)), chain),
        expire: (k: string, s: number) => (ops.push(() => expire(k, s)), chain),
        exec: async () => ops.map(op => [null, op()]),
      };
      return chain;
    },
  };
}

const message = {
  customerName: 'Sara',
  customerPhone: '+201012345678',
  orderNumber: 'ORD-7',
  storeId: 's1',
  storeName: 'Shop',
  cartUrl: 'https://s1.ebda.app/cart',
  locale: 'en' as const,
};

describe('a store over its hourly message limit, with a reminder being retried', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.enqueue.mockClear();
    Object.assign(redis as unknown as object, { client: clockedClient(), isConnected: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(redis as unknown as object, { client: null, isConnected: false });
  });

  it('is free again an hour after the window opened, so order messages go out', async () => {
    const reminder = () => notificationDispatcher.dispatch('s1', 'cart_abandoned_step1', message);
    for (let i = 0; i < 100; i++) await reminder();
    expect(h.enqueue).toHaveBeenCalledTimes(100);
    expect(await reminder()).toEqual({ accepted: 0, failed: 1 });

    for (let retry = 0; retry < 3; retry++) {
      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      await reminder();
    }
    h.enqueue.mockClear();
    await notificationDispatcher.dispatch('s1', 'order_shipped', message);

    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });
});
