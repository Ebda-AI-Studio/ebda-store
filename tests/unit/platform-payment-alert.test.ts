/**
 * A store paid EBDA by InstaPay and the receipt waits for the platform operator: he is alerted at once (2026-12-23: a store paid, phoned to
 * say so, and nothing had told him; the only word was the once-a-day reminder of the billing job).
 * Mutations: drop the `enqueuePlatformPaymentAlert` call in submitSubscriptionReceipt -> "auto-confirm off" goes red; drop the
 * `alert-operator` step in instapay-auto-confirm -> "left to a person" goes red; drop either channel in the job -> its own test goes red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORE = '11111111-1111-4111-8111-111111111111';
const CLAIM = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({
  config: {
    nodeEnv: 'production',
    adminUrl: 'https://store.ebda.app',
    onesignalAdminAppId: 'admin-app',
    onesignalAdminRestApiKey: 'admin-key',
  } as Record<string, unknown>,
  autoEnqueue: vi.fn(async (): Promise<string> => 'skipped'),
  decide: vi.fn(
    async (): Promise<{ state: string; reasons: string[] }> => ({
      state: 'needs_human',
      reasons: [],
    })
  ),
  send: vi.fn(async (_e: unknown) => undefined),
  alert: vi.fn(async (): Promise<string> => 'sent'),
  devices: vi.fn(
    async (_role: string, _store: string | null): Promise<string[]> => ['phone', 'mac']
  ),
  claim: { status: 'pending', amountMinor: 149000, planCode: 'basic' } as Record<
    string,
    unknown
  > | null,
}));

vi.mock('@api/config', async importOriginal => ({
  ...(await importOriginal<object>()),
  config: h.config,
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    send: h.send,
    createFunction: (options: { id: string }, handler: unknown) => ({
      id: options.id,
      options,
      handler,
    }),
  },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/lib/definer', async importOriginal => ({
  ...(await importOriginal<object>()),
  adminPushPlayerIds: h.devices,
}));
vi.mock('@api/services/platform/cutover', async importOriginal => ({
  ...(await importOriginal<object>()),
  platformFamilyOnD1: async (family: string) => family === 'ops',
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  prisma: {
    // no platform VAT row = VAT off
    systemSetting: { findUnique: async () => null },
    plan: {
      findUnique: async () => ({
        code: 'growth',
        priceMonthlyMinor: 349000,
        priceYearlyMinor: 3490000,
      }),
    },
  },
  runInStoreScope: (_id: string, fn: () => unknown) => fn(),
  withStore: async (_id: string, fn: (t: unknown) => unknown) =>
    fn({
      store: {
        findUnique: async () => ({
          name: 'Cairo Candles',
          slug: 'cairo-candles',
          ownerId: null,
          billingSuspendedReason: null,
        }),
      },
      storeSubscription: {
        findUnique: async () => ({
          id: 'sub1',
          status: 'active',
          planCode: 'growth',
          pendingPlanCode: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          paymentReference: 'EBD-TESTREF1',
        }),
      },
      manualPaymentClaim: {
        count: async () => 0,
        create: async ({ data }: { data: Record<string, unknown> }) => ({ id: CLAIM, ...data }),
        findFirst: async () => h.claim,
      },
      billingEvent: { findFirst: async () => null },
      instapayReceipt: {
        update: async () => ({
          id: 'r1',
          kind: 'subscription',
          status: 'submitted',
          flags: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
    }),
  acrossStores: vi.fn(),
  currentStoreId: () => null,
}));
vi.mock('@api/services/billing/manual-config', () => ({
  instapayHandle: () => 'ebda@instapay',
  instapayMobile: () => null,
  instapayPayees: () => [],
  instapayQrUrl: () => null,
}));
vi.mock('@api/services/payment-providers/instapay-receipt.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  InstapayReceiptService: { submit: async () => ({ id: 'r1', status: 'submitted' }) },
}));
vi.mock('@api/services/billing/instapay-auto-confirm.service', () => ({
  enqueueAutoConfirm: h.autoEnqueue,
  decideAndActivate: h.decide,
  releaseDedupeAfterReject: vi.fn(),
  releaseDedupeAfterVoid: vi.fn(),
}));

import { submitSubscriptionReceipt } from '@api/services/billing/account.service';
import { instapayAutoConfirm } from '@api/lib/inngest/functions/instapay-auto-confirm';
import { platformPaymentAlert } from '@api/lib/inngest/functions/platform-payment-alert';
import { JOBS_MAP } from '@api/lib/jobs/jobs-map';
import type { JobDef } from '@api/lib/jobs/types';

const waiting = {
  name: 'billing/platform-payment.waiting',
  id: `platform-payment-alert-${CLAIM}`,
  data: { storeId: STORE, claimId: CLAIM },
};
const submit = (addon = true) =>
  submitSubscriptionReceipt({
    storeId: STORE,
    receiptId: 'r1',
    fields: { reference: '123456789012' } as never,
    ...(addon ? { addon: { planCode: 'addon:feature:product-faq', amountMinor: 5000 } } : {}),
  });
const run = (job: JobDef, name: string) =>
  job.handler({
    event: { name, data: { storeId: STORE, claimId: CLAIM } },
    step: {
      run: async (_: string, fn: () => unknown) => fn(),
      sendEvent: async (_: string, e: unknown) => h.send(e),
    },
    runId: 'test',
    attempt: 0,
  } as never);

const post = vi.fn();
const answer = (body: unknown, status = 200) =>
  post.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  h.claim = { status: 'pending', amountMinor: 149000, planCode: 'basic' };
  vi.stubGlobal('fetch', post);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  post.mockReset();
});

describe('a receipt that waits for the operator raises the alert', () => {
  it('auto-confirm off (production today): the submit itself raises it, once, for this claim', async () => {
    await submit();
    expect(h.send).toHaveBeenCalledExactlyOnceWith(waiting);
  });

  it('a plan receipt raises it exactly like an add-on receipt', async () => {
    await submit(false);
    expect(h.send).toHaveBeenCalledExactlyOnceWith(waiting);
  });

  it('auto-confirm could not be asked: raised all the same', async () => {
    h.autoEnqueue.mockResolvedValueOnce('failed');
    await submit();
    expect(h.send).toHaveBeenCalledExactlyOnceWith(waiting);
  });

  it('auto-confirm was asked: the submit stays quiet, the decision job speaks', async () => {
    h.autoEnqueue.mockResolvedValueOnce('queued');
    await submit();
    expect(h.send).not.toHaveBeenCalled();
  });

  it.each(['needs_human', 'failed'])('a decision left to a person (%s) raises it', async state => {
    h.decide.mockResolvedValueOnce({ state, reasons: ['KILL_STORE'] });
    await run(instapayAutoConfirm, 'instapay/auto-confirm.requested');
    expect(h.send).toHaveBeenCalledExactlyOnceWith(waiting);
  });

  it.each(['auto_confirmed', 'skipped'])(
    'a decision that is not waiting (%s) does not',
    async state => {
      h.decide.mockResolvedValueOnce({ state, reasons: [] });
      await run(instapayAutoConfirm, 'instapay/auto-confirm.requested');
      expect(h.send).not.toHaveBeenCalled();
    }
  );

  it('a queue that is down never fails the merchant upload', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));
    await expect(submit()).resolves.toMatchObject({ claim: { id: CLAIM } });
  });
});

describe('the alert reaches the operator', () => {
  it('Telegram: the store, the amount and the page where it is reviewed', async () => {
    answer({ id: 'n1' });
    await run(platformPaymentAlert, waiting.name);
    expect(h.alert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope: 'store',
        store: { id: STORE, name: 'Cairo Candles', slug: 'cairo-candles' },
        throttleBy: CLAIM,
        body: expect.stringMatching(/1,490.*https:\/\/store\.ebda\.app\/billing-events$/),
      })
    );
  });

  it('push: every super admin device, never the merchant, opening the billing page', async () => {
    answer({ id: 'n1' });
    expect(await run(platformPaymentAlert, waiting.name)).toMatchObject({ push: 'sent' });
    expect(h.devices.mock.calls).toEqual([['super_admin', null]]);
    const [, init] = post.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toMatchObject({
      app_id: 'admin-app',
      include_player_ids: ['phone', 'mac'],
      idempotency_key: CLAIM,
      url: 'https://store.ebda.app/billing-events',
      contents: { en: expect.stringContaining('Cairo Candles paid 1490.00 EGP for its plan') },
    });
  });

  it('OneSignal refuses: the step throws, so the job tries again', async () => {
    answer({ errors: ['down'] }, 503);
    await expect(run(platformPaymentAlert, waiting.name)).rejects.toThrow('503');
    expect(platformPaymentAlert.options.retries).toBeGreaterThan(0);
  });

  it('a 200 that reached no device is reported as such, not as sent', async () => {
    answer({ id: '', errors: ['All included players are not subscribed'] });
    expect(await run(platformPaymentAlert, waiting.name)).toMatchObject({ push: 'no_devices' });
  });

  it('Telegram failed and no device was reached: the run fails, nobody was told', async () => {
    h.alert.mockResolvedValueOnce('failed');
    answer({ id: '' });
    await expect(run(platformPaymentAlert, waiting.name)).rejects.toThrow(
      'no operator was alerted'
    );
  });

  it('Telegram failed but the push arrived: he was told, the run is fine', async () => {
    h.alert.mockResolvedValueOnce('failed');
    answer({ id: 'n1' });
    expect(await run(platformPaymentAlert, waiting.name)).toMatchObject({ push: 'sent' });
  });

  it.each(['confirmed', 'rejected'])('a claim already %s sends nothing', async status => {
    h.claim = { status, amountMinor: 149000, planCode: 'basic' };
    await run(platformPaymentAlert, waiting.name);
    expect(h.alert).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('one run per payment: keyed on the claim, on the runner that dedupes by key', () => {
    expect(platformPaymentAlert.options.idempotency).toBe('event.data.claimId');
    expect(JOBS_MAP['platform-payment-alert']).toMatchObject({
      kind: 'workflow',
      trigger: 'event',
    });
  });
});
