/**
 * PAY-CHECK-BEFORE-RETRY-1222: before a second payment opens for an order, the payment company is asked about the
 * earlier attempt. Paid = the order is finished; not confirmed = nothing opens; failed = the new one may open.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  orderPaymentStatus: 'unpaid',
  orderStatus: 'pending',
  config: vi.fn(),
  lockDown: false,
  locks: new Map<string, string>(),
  status: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(async () => 'sent'),
  tell: vi.fn(),
}));
vi.mock('@api/lib/online-on-cash-notify', () => ({ tellMerchantOfOnlineOnCash: h.tell }));

vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: async (_s: string, fn: () => unknown) => fn(),
  withStore: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeMoney: async () => undefined,
  storeDb: async () => ({
    payment: { findMany: async () => h.rows },
    order: {
      findFirst: async () => ({
        id: 'o1',
        storeId: 's1',
        status: h.orderStatus,
        paymentStatus: h.orderPaymentStatus,
        total: 5000,
        walletAmount: 0,
        locale: 'ar',
        orderNumber: 'A-7',
      }),
    },
    paymentConfig: { findFirst: h.config },
  }),
}));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    isAvailable: () => !h.lockDown,
    getClient: () => ({
      set: async (k: string, v: string) => (h.locks.has(k) ? null : (h.locks.set(k, v), 'OK')),
      get: async (k: string) => h.locks.get(k) ?? null,
      del: async (k: string) => void h.locks.delete(k),
    }),
  },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/services/payment-confirm.service', () => ({
  confirmPaymentFromProviderStatus: h.confirm,
}));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: { getPaymentStatus: h.status },
}));
vi.mock('@api/services/payment-providers/paymob.provider', () => ({
  PAYMOB_MAX_EXPIRATION_SECONDS: 3_110_400,
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  CHECK_DEADLINE_MS,
  checkEarlierAttempts,
  claimPayLock,
  sameLink,
} from '@api/services/payment-pay-check';
import { getProviderEntry } from '@ebda/shared';
import { encryptCredentialBlob } from '@api/services/payment-providers/credentials';

/** A setup as merchants save it today: the key is in the encrypted blob (live mode), the old columns are empty. */
const setup = (over: Record<string, unknown> = {}) => {
  const field = getProviderEntry('kashier')!.fields.find(f => f.bind === 'apiKey')!.key;
  return {
    provider: 'kashier',
    isEnabled: true,
    testMode: false,
    credentials: encryptCredentialBlob({ live: { [field]: 'k' } }),
    apiKey: null,
    ...over,
  };
};

const HOUR = 3_600_000;
const row = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  provider: 'paymob',
  status: 'pending',
  transactionId: 't1',
  amount: 5000,
  currency: 'EGP',
  metadata: {},
  paymentUrl: 'https://gw.test/pay',
  createdAt: new Date(),
  ...over,
});
const check = async () => checkEarlierAttempts('s1', 'o1', await claimPayLock('s1', 'o1'));
const refused = (code: string) => expect.objectContaining({ code });
const gatewayError = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  vi.clearAllMocks();
  // clearing keeps implementations: a test that "finishes the order" must not do it for the next one
  h.confirm.mockReset();
  h.rows = [];
  h.orderPaymentStatus = 'unpaid';
  h.orderStatus = 'pending';
  h.config.mockResolvedValue(setup());
  h.lockDown = false;
  h.locks.clear();
});
afterEach(() => vi.useRealTimers());

describe('the earlier attempt is asked about first', () => {
  it('a first payment asks nobody, even with the lock store down', async () => {
    h.lockDown = true;
    await expect(check()).resolves.toMatchObject({ waiting: [] });
    expect(h.status).not.toHaveBeenCalled();
  });

  it.each(['failed', 'cancelled', 'expired'])('%s at the company: a new one may open', async s => {
    h.rows = [row()];
    h.status.mockResolvedValue({ status: s });
    const out = await check();
    expect(out.waiting).toEqual([]);
    expect([...out.dead]).toEqual(['t1']);
  });

  it('a link a minute past its own end is not handed back', async () => {
    h.rows = [row({ provider: 'kashier', createdAt: new Date(Date.now() - 61 * 60_000) })];
    h.status.mockResolvedValue({ status: 'pending' });
    const out = await check();
    expect(out.waiting).toHaveLength(1); // still inside the margin: nothing new opens
    expect(sameLink(out, 'kashier')).toBeNull();
  });

  it.each(['pending', 'processing'])('%s: nothing new, the same link again', async s => {
    h.rows = [row()];
    h.status.mockResolvedValue({ status: s });
    const out = await check();
    expect(sameLink(out, 'paymob')?.data.paymentUrl).toBe('https://gw.test/pay');
    expect(sameLink(out, 'kashier')).toBeNull();
    expect(sameLink(out, 'cod')).toBeNull();
  });

  it('paid, on a row we had recorded failed: the order is finished and nothing opens', async () => {
    h.rows = [row({ status: 'failed' })];
    h.status.mockResolvedValue({ status: 'completed' });
    h.confirm.mockImplementation(async () => void (h.orderPaymentStatus = 'paid'));
    await expect(check()).rejects.toEqual(refused('ORDER_ALREADY_PAID'));
    expect(h.confirm).toHaveBeenCalledTimes(1);
  });

  it('paid on an older attempt, not the newest one', async () => {
    h.rows = [row({ id: 'p2', transactionId: 't2' }), row({ status: 'failed' })];
    h.status.mockImplementation(async (ref: string) => ({
      status: ref === 't1' ? 'completed' : 'pending',
    }));
    h.confirm.mockImplementation(async () => void (h.orderPaymentStatus = 'paid'));
    await expect(check()).rejects.toEqual(refused('ORDER_ALREADY_PAID'));
  });

  it('paid but held for its amount: not "already paid"', async () => {
    h.rows = [row()];
    h.status.mockResolvedValue({ status: 'completed' });
    await expect(check()).rejects.toEqual(refused('PAYMENT_NOT_CONFIRMED'));
  });

  it.each(['refunded', 'partially_refunded', 'disputed'])(
    '%s: never recorded as paid, a person is told',
    async s => {
      h.rows = [row()];
      h.status.mockResolvedValue({ status: s });
      await expect(check()).rejects.toEqual(refused('PAYMENT_NOT_CONFIRMED'));
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.alert).toHaveBeenCalledTimes(1);
    }
  );

  it('no answer in time: nothing opens', async () => {
    vi.useFakeTimers();
    h.rows = [row()];
    h.status.mockReturnValue(new Promise(() => {}));
    const pending = check();
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS + 1);
    await expect(pending).resolves.toMatchObject({ waiting: [{ id: 'p1' }] });
  });

  it.each([
    ['kashier', {}, 30 * 60_000, 'waiting'],
    ['kashier', {}, 2 * HOUR, 'dead'],
    ['paymob', {}, 72 * HOUR, 'waiting'],
    ['geidea', {}, 720 * HOUR, 'waiting'],
    ['fawry', { instruction: { expiresAt: new Date(Date.now() - HOUR) } }, 2 * HOUR, 'dead'],
    ['fawry', { instruction: { expiresAt: new Date(Date.now() + HOUR) } }, 2 * HOUR, 'waiting'],
  ])('%s with no payment found, link %j, made %i ms ago: %s', async (provider, meta, age, is) => {
    h.rows = [row({ provider, metadata: meta, createdAt: new Date(Date.now() - age) })];
    h.status.mockRejectedValue(gatewayError('PAYMENT_NOT_FOUND'));
    const out = await check();
    expect(out.waiting.length).toBe(is === 'waiting' ? 1 : 0);
  });

  it('a company that cannot be reached: nothing opens, however old the link', async () => {
    h.rows = [row({ provider: 'kashier', createdAt: new Date(Date.now() - 720 * HOUR) })];
    h.status.mockRejectedValue(gatewayError('PROVIDER_UNAVAILABLE'));
    await expect(check()).resolves.toMatchObject({ waiting: [{ id: 'p1' }] });
  });

  it('two taps at once: the second is refused and asks nobody', async () => {
    h.rows = [row()];
    await claimPayLock('s1', 'o1');
    await expect(check()).rejects.toEqual(refused('PAYMENT_IN_PROGRESS'));
    expect(h.status).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'refunded'])('a %s order never gets its old link back', async s => {
    h.rows = [row()];
    h.status.mockResolvedValue({ status: 'pending' });
    h.orderStatus = s;
    await expect(check()).rejects.toEqual(refused('ORDER_NOT_PAYABLE'));
  });

  it('an order cancelled while the company was being asked', async () => {
    h.rows = [row()];
    h.status.mockImplementation(async () => {
      h.orderStatus = 'cancelled';
      return { status: 'pending' };
    });
    await expect(check()).rejects.toEqual(refused('ORDER_NOT_PAYABLE'));
  });

  it.each([
    ['pending', 0],
    ['processing', 1], // money may be reserved
  ])('%s on a link that has ended: %i still waiting', async (status, waiting) => {
    h.rows = [row({ provider: 'kashier', createdAt: new Date(Date.now() - 2 * HOUR) })];
    h.status.mockResolvedValue({ status });
    expect((await check()).waiting).toHaveLength(waiting);
  });

  it('"not captured" on an ended link is finished', async () => {
    h.rows = [row({ provider: 'kashier', createdAt: new Date(Date.now() - 2 * HOUR) })];
    h.status.mockRejectedValue(gatewayError('PAYMENT_NOT_CAPTURED'));
    expect((await check()).waiting).toHaveLength(0);
  });

  it.each([
    ['the setup is gone', () => h.config.mockResolvedValue(null), 0],
    ['the setup is off', () => h.config.mockResolvedValue(setup({ isEnabled: false })), 0],
    ['the setup is on', () => h.config.mockResolvedValue(setup()), 1],
    ['the setup cannot be read', () => h.config.mockRejectedValue(new Error('down')), 1],
  ])('a company we cannot call, link ended, %s: %i still waiting', async (_n, arrange, waiting) => {
    arrange();
    h.rows = [row({ provider: 'kashier', createdAt: new Date(Date.now() - 2 * HOUR) })];
    h.status.mockRejectedValue(gatewayError('PAYMENT_PROVIDER_NOT_CONFIGURED'));
    expect((await check()).waiting).toHaveLength(waiting);
  });

  it('two attempts both paid: a person is told', async () => {
    h.rows = [row({ id: 'p2', transactionId: 't2' }), row()];
    h.status.mockResolvedValue({ status: 'completed' });
    h.confirm.mockImplementation(async () => void (h.orderPaymentStatus = 'paid'));
    await expect(check()).rejects.toEqual(refused('ORDER_ALREADY_PAID'));
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it('an old link for another amount is not offered', async () => {
    h.rows = [row({ amount: 4000 })];
    h.status.mockResolvedValue({ status: 'pending' });
    expect(sameLink(await check(), 'paymob')).toBeNull();
  });

  it('lock store down, a link still waiting: the same link, which opens nothing', async () => {
    h.lockDown = true;
    h.rows = [row()];
    h.status.mockResolvedValue({ status: 'pending' });
    expect(sameLink(await check(), 'paymob')?.data.paymentUrl).toBe('https://gw.test/pay');
  });

  it('lock store down, every earlier attempt over: nothing new opens', async () => {
    h.lockDown = true;
    h.rows = [row()];
    h.status.mockResolvedValue({ status: 'failed' });
    await expect(check()).rejects.toEqual(refused('PAYMENT_NOT_CONFIRMED'));
  });

  it('lock store down, the company says paid: the order is finished', async () => {
    h.lockDown = true;
    h.rows = [row()];
    h.status.mockResolvedValue({ status: 'completed' });
    h.confirm.mockImplementation(async () => void (h.orderPaymentStatus = 'paid'));
    await expect(check()).rejects.toEqual(refused('ORDER_ALREADY_PAID'));
  });

  it('releasing an expired lock leaves the next tap its own', async () => {
    const first = await claimPayLock('s1', 'o1');
    h.locks.clear(); // expired
    await claimPayLock('s1', 'o1');
    await first.release();
    expect(h.locks.size).toBe(1);
  });
});

describe('a company that can never be asked (PAY-CHECK-BROKEN-KEY-1222)', () => {
  const ended = () => new Date(Date.now() - 2 * HOUR);
  const live = () => new Date(Date.now() - 30 * 60_000);
  const old = (over: Record<string, unknown> = {}) =>
    row({ provider: 'kashier', createdAt: ended(), ...over });
  const keyError = () =>
    Object.assign(gatewayError('PROVIDER_MISCONFIGURED'), { keyProblem: true });

  it('the key is missing or refused, link ended: a new one may open and the merchant is told', async () => {
    h.rows = [old()];
    h.status.mockRejectedValue(keyError());
    const out = await check();
    expect(out.waiting).toEqual([]);
    expect([...out.dead]).toEqual(['t1']);
    expect(h.tell).toHaveBeenCalledWith('s1', [
      {
        kind: 'unchecked_earlier_payment',
        orderId: 'o1',
        context: { orderNumber: 'A-7', reference: 't1' },
      },
    ]);
  });

  it('the same key problem before the link has ended: still blocks, nobody is told', async () => {
    h.rows = [old({ createdAt: live() })];
    h.status.mockRejectedValue(keyError());
    expect((await check()).waiting).toHaveLength(1);
    expect(h.tell).not.toHaveBeenCalled();
  });

  it.each([
    ['PROVIDER_MISCONFIGURED'], // a 403, or a setting that is wrong: not proof about the key
    ['PROVIDER_UNAVAILABLE'],
    ['PROVIDER_TIMEOUT'],
    ['PROVIDER_REJECTED'],
  ])('%s without a key problem blocks, however old the link', async code => {
    h.rows = [old()];
    h.status.mockRejectedValue(gatewayError(code));
    expect((await check()).waiting).toHaveLength(1);
    expect(h.tell).not.toHaveBeenCalled();
  });

  it.each([['PROVIDER_MISCONFIGURED'], ['PAYMENT_PROVIDER_NOT_CONFIGURED']])(
    '%s while the stored key cannot be decrypted: still blocks',
    async code => {
      h.config.mockResolvedValue(setup({ credentials: 'not-a-cipher' }));
      h.rows = [old()];
      h.status.mockRejectedValue(gatewayError(code));
      expect((await check()).waiting).toHaveLength(1);
      expect(h.tell).not.toHaveBeenCalled();
    }
  );

  it('a working setup whose key is only in the credentials blob: NOT_CONFIGURED still blocks', async () => {
    h.rows = [old()];
    h.status.mockRejectedValue(gatewayError('PAYMENT_PROVIDER_NOT_CONFIGURED'));
    expect((await check()).waiting).toHaveLength(1);
    expect(h.tell).not.toHaveBeenCalled();
  });

  it.each([
    ['gone', () => null],
    ['off', () => setup({ isEnabled: false })],
    ['without a key for the active mode', () => setup({ testMode: true })],
  ])('the setup is %s, link ended: a new one may open, the merchant is told', async (_n, cfg) => {
    h.config.mockResolvedValue(cfg());
    h.rows = [old()];
    h.status.mockRejectedValue(gatewayError('PAYMENT_PROVIDER_NOT_CONFIGURED'));
    expect((await check()).waiting).toHaveLength(0);
    expect(h.tell).toHaveBeenCalledTimes(1);
  });

  it('two such attempts: one alert (a repeat is stopped by the notifier, see its test)', async () => {
    h.rows = [old({ id: 'p2', transactionId: 't2' }), old()];
    h.status.mockRejectedValue(keyError());
    await check();
    expect(h.tell).toHaveBeenCalledTimes(1);
    // one message, every reference to look up
    expect(h.tell.mock.calls[0][1]).toMatchObject([{ context: { reference: 't2, t1' } }]);
  });

  it('another attempt still waiting: nothing opens, so nobody is told yet', async () => {
    h.rows = [old(), row({ id: 'p2', transactionId: 't2' })];
    h.status.mockImplementation(async (ref: string) => {
      if (ref === 't1') throw keyError();
      return { status: 'pending' };
    });
    expect((await check()).waiting).toHaveLength(1);
    expect(h.tell).not.toHaveBeenCalled();
  });

  it('an alert that cannot be sent does not keep the shopper blocked', async () => {
    h.tell.mockRejectedValueOnce(new Error('down'));
    h.rows = [old()];
    h.status.mockRejectedValue(keyError());
    expect((await check()).waiting).toHaveLength(0);
    expect(h.tell).toHaveBeenCalledTimes(1);
  });
});

describe('every way to open a payment for an existing order asks first', () => {
  const src = (file: string) =>
    fs.readFileSync(path.resolve(__dirname, '../../apps/api/src', file), 'utf8');
  // the chat tool (mcp/tools/order.tools.ts) is not here: it only pays the order it has just made
  // each search is bounded to its own handler: one route's check must not cover another
  it.each([
    ['routes/payment.routes.ts', 'router.post(', 'PaymentService.requestProviderPayment('],
    ['routes/payment.routes.ts', 'router.post(', 'PaymentService.retryPayment('],
    ['routes/order.routes.ts', 'router.post(', 'PaymentService.createPayment('],
    ['lib/wa/bridge/do-port.ts', 'async issuePaymentLink(', 'PaymentService.createPayment('],
  ])('%s, in the %s that calls %s, asks first', (file, handler, opens) => {
    const text = src(file);
    const at = text.indexOf(opens);
    const from = text.lastIndexOf(handler, at);
    expect(from).toBeGreaterThan(0);
    expect(text.slice(from, at)).toContain('checkEarlierAttempts(');
  });

  it('there is no other opener in the API', () => {
    const root = path.resolve(__dirname, '../../apps/api/src');
    const found = fs
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(
        f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('payment.factory.ts')
      )
      .filter(f =>
        /PaymentService\.(createPayment|retryPayment|requestProviderPayment)\(/.test(src(f))
      )
      .sort();
    expect(found).toEqual([
      'lib/wa/bridge/do-port.ts',
      'mcp/tools/order.tools.ts', // pays only the order it has just made
      'routes/order.routes.ts',
      'routes/payment.routes.ts',
    ]);
  });
});
