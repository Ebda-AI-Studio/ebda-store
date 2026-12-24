import { describe, it, expect, vi, beforeEach } from 'vitest';

const { notifyStore, sendNotice, invalidateCache, bustStoreCaches } = vi.hoisted(() => ({
  notifyStore: vi.fn(),
  sendNotice: vi.fn(),
  invalidateCache: vi.fn(),
  bustStoreCaches: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: {
        findUnique: async () => ({
          name: 'Shop',
          slug: 'shop',
          domain: null,
          settings: { defaultLanguage: 'ar' },
          ownerId: 'u1',
          owner: { email: 'm@example.com' },
        }),
      },
      storeSubscription: { findUnique: async () => ({ planCode: 'starter' }) },
      plan: { findMany: async () => [{ code: 'starter', nameEn: 'Starter', nameAr: 'ستارتر' }] },
    }),
}));
vi.mock('../../config', () => ({ config: { adminUrl: 'https://admin.test' } }));
vi.mock('../../lib/logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../email.service', () => ({
  EmailService: { sendSubscriptionBillingNotice: sendNotice },
}));
vi.mock('../socket.service', () => ({ socketService: { notifyStore } }));
vi.mock('../feature.service', () => ({ featureService: { invalidateCache } }));
vi.mock('../store.service', () => ({ bustStoreCaches }));
vi.mock('./account.service', () => ({ reconcileStoreAccess: vi.fn(), instapayDetails: vi.fn() }));
vi.mock('../alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('./grants.service', () => ({ awardGrantsAfterPayment: vi.fn() }));
vi.mock('./manual-config', () => ({
  supportContact: () => ({ whatsappUrl: 'https://wa.me/1', email: 's@example.com' }),
}));
vi.mock('@ebda/shared', async importOriginal => ({
  // the add-on catalog (pulled in by billing-notify) reads the shared feature registry, so keep the real module
  ...(await importOriginal<object>()),
  purchaseEventId: () => 'e',
  billingPaymentNumber: () => 'n',
  EBDA_BILLING_BARCODE_SHAPE: 'x',
}));
vi.mock('../ebda-ads-emit', () => ({ emitEbdaConversion: vi.fn() }));
vi.mock('../barcode-image.service', () => ({ ensureEmailBarcode: vi.fn() }));

import { runBillingEffects } from './billing-notify';
import { reconcileStoreAccess } from './account.service';
import { sendAlert } from '../alerts.service';
import {
  subscriptionBillingTemplate,
  type SubscriptionBillingNoticeData,
} from '../email-templates/subscription-billing';

beforeEach(() => vi.clearAllMocks());

describe('the reopening after a payment (PAY-REOPENS-NOW-1222)', () => {
  const paid = { kind: 'payment_recorded', storeId: 's1' } as const;

  it('is tried again when it fails, and nobody is paged when a later try works', async () => {
    vi.mocked(reconcileStoreAccess).mockRejectedValueOnce(new Error('d1 busy'));
    await runBillingEffects([paid]);
    expect(reconcileStoreAccess).toHaveBeenCalledTimes(2);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('pages us when it keeps failing: a merchant who paid may still be closed', async () => {
    for (let i = 0; i < 3; i++)
      vi.mocked(reconcileStoreAccess).mockRejectedValueOnce(new Error('d1 down'));
    await runBillingEffects([paid]);
    expect(reconcileStoreAccess).toHaveBeenCalledTimes(3);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', throttleBy: 's1' })
    );
  });
});

describe('merchant billing notices (S2-1/2, S2-11)', () => {
  it('tells the merchant why an InstaPay receipt was rejected: bell + email with the reason', async () => {
    await runBillingEffects([
      { kind: 'payment_rejected', storeId: 's1', note: 'المبلغ غير مطابق' },
    ]);
    expect(notifyStore).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        type: 'billing_payment_rejected',
        message: expect.stringContaining('المبلغ غير مطابق'),
      })
    );
    expect(sendNotice).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ kind: 'payment_rejected', reason: 'المبلغ غير مطابق' }),
      'ar'
    );
  });

  it('the platform note "rejected by owner" reaches the merchant as the team decision, in the bell and in the email', async () => {
    await runBillingEffects([
      { kind: 'payment_rejected', storeId: 's1', note: 'rejected by owner' },
    ]);
    const bell = (notifyStore.mock.calls[0]![1] as { message: string }).message;
    const mail = (sendNotice.mock.calls[0]![1] as { reason: string }).reason;
    for (const text of [bell, mail]) {
      expect(text).not.toMatch(/rejected by owner/i);
      expect(text).toContain('رفضه بعد المراجعة');
    }
    // the e-mail template maps it too, whoever hands it the raw note, in both languages
    const raw = {
      ...(sendNotice.mock.calls[0]![1] as SubscriptionBillingNoticeData),
      reason: 'rejected by owner',
    };
    expect(subscriptionBillingTemplate.ar(raw)).toContain('رفضه بعد المراجعة');
    expect(subscriptionBillingTemplate.en(raw)).toContain('team rejected it after review');
    expect(subscriptionBillingTemplate.en(raw)).not.toMatch(/rejected by owner/i);
  });

  it('a rejection names the date the store stays open until; the second one also that another receipt does not delay the pause', async () => {
    const openUntil = new Date('2026-12-14T09:00:00Z');
    for (const last of [false, true]) {
      vi.clearAllMocks();
      await runBillingEffects([
        { kind: 'payment_rejected', storeId: 's1', note: 'السبب', openUntil, last },
      ]);
      const bell = (notifyStore.mock.calls[0]![1] as { message: string }).message;
      const mail = (sendNotice.mock.calls[0]![1] as { reason: string }).reason;
      for (const text of [bell, mail]) {
        expect(text).toContain('متجرك هيفضل مفتوح لحد يوم 2026-12-14');
        expect(text.includes('مش هيأجل وقف المتجر')).toBe(last);
      }
    }
  });

  it('a rejection after the merchant cancelled says that the plan ended, or when it ends, and promises no open days', async () => {
    for (const [planEnds, says] of [
      ['now', 'فباقتك خلصت دلوقتي'],
      [new Date('2026-12-14T09:00:00Z'), 'فباقتك هتخلص يوم 2026-12-14'],
    ] as const) {
      vi.clearAllMocks();
      await runBillingEffects([
        { kind: 'payment_rejected', storeId: 's1', note: 'السبب', planEnds },
      ]);
      const bell = (notifyStore.mock.calls[0]![1] as { message: string }).message;
      const mail = (sendNotice.mock.calls[0]![1] as { reason: string }).reason;
      for (const text of [bell, mail]) {
        expect(text).toContain(says);
        expect(text).not.toContain('هيفضل مفتوح');
      }
    }
  });

  it.each([
    ['stays', 'إنت لغيت اشتراكك، فباقتك هتخلص في اليوم ده.'],
    ['removed', 'الإلغاء اتشال، وباقتك مكملة.'],
    [undefined, null],
  ] as const)(
    'a confirmed payment of a merchant who cancelled says what became of it: %s',
    async (cancellation, says) => {
      await runBillingEffects([
        {
          kind: 'payment_confirmed',
          storeId: 's1',
          planCode: 'starter',
          periodEnd: new Date('2027-01-06T09:00:00Z'),
          cancellation,
        },
      ]);
      const bell = (notifyStore.mock.calls[0]![1] as { message: string }).message;
      const data = sendNotice.mock.calls[0]![1] as SubscriptionBillingNoticeData;
      for (const text of [bell, subscriptionBillingTemplate.ar(data)]) {
        expect(text).toContain('مدفوعة حتى 2027-01-06.');
        if (says) expect(text).toContain(says);
        else expect(text).not.toMatch(/لغيت|الإلغاء/);
      }
      if (says) expect(subscriptionBillingTemplate.en(data)).toContain(says); // both templates print the sentence
    }
  );

  it('a canceled store is told orders are paused, never that Free limits apply', async () => {
    await runBillingEffects([{ kind: 'downgraded', storeId: 's1', reason: 'canceled' }]);
    const note = notifyStore.mock.calls[0]![1] as { message: string };
    expect(note.message).toContain('مش هيستقبل طلبات جديدة');
    expect(note.message).not.toMatch(/Free|المجانية/);
    expect(sendNotice).not.toHaveBeenCalled();
  });
});

describe('add-on grant / refund drops EVERY entitlement layer (review of #775)', () => {
  it('addon_granted clears the feature map AND the public store payload at once', async () => {
    await runBillingEffects([{ kind: 'addon_granted', storeId: 's1' }]);
    expect(invalidateCache).toHaveBeenCalledWith('s1');
    expect(bustStoreCaches).toHaveBeenCalledWith('s1', 'shop', null);
  });
});
