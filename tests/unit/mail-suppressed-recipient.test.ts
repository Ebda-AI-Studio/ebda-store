/**
 * Production 2026-12-07: a recipient on Cloudflare's suppression list made the review-request job fail,
 * retry and page P1. Background jobs that send mail directly now treat a suppressed recipient as routine
 * (skipped, no address in the log, nothing stamped as sent, no retry); every other error keeps its
 * behaviour. Sign-in / verification mail (a person waits for it) is NOT wrapped and still throws.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  stamp: vi.fn(async () => ({})),
  handlers: {} as Record<string, (ctx: unknown) => Promise<unknown>>,
  warn: vi.fn(),
  error: vi.fn(),
  targetMock: vi.fn(),
}));

vi.mock('@api/config', () => ({ config: {} }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: h.warn, error: h.error, debug: vi.fn() },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    createFunction: (cfg: { id: string }, handler: (ctx: unknown) => Promise<unknown>) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: {
    sendReviewRequest: (...a: unknown[]) => h.send(...a),
    sendStoreContactMessage: (...a: unknown[]) => h.send(...a),
  },
}));
vi.mock('@api/services/store-contact.service', () => ({ storeContactTarget: h.targetMock }));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn(async () => true) },
}));
vi.mock('@api/lib/review-token', () => ({ signReviewToken: () => 'tok' }));
vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    order: {
      findUnique: async () => ({
        id: 'o1',
        status: 'delivered',
        storeId: 's1',
        locale: 'en',
        customerId: 'c1',
        reviewRequestSentAt: null,
        shippingAddress: null,
        items: [{ productId: 'p1', product: { id: 'p1', name: 'Ring', nameAr: null, images: [] } }],
      }),
    },
  }),
  storeMoney: async () => ({ orderStamp: h.stamp }),
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  storeActiveForJob: async () => true,
  runInStoreCtx: (_s: string, fn: () => unknown) => fn(),
  customersById: async () =>
    new Map([['c1', { email: 'buyer@example.test', firstName: 'Mona', lastName: 'A' }]]),
  withStoreDb: async () => ({ slug: 'shop', domain: null }),
}));

import { setCfBindings, clearCfBindings } from '@api/cf/bindings';
import {
  EmailSendError,
  sendMail,
  sendUnlessSuppressed,
  isSuppressedRecipientError,
} from '@api/services/mail-transport';
import '@api/lib/inngest/functions/review-request';
import { handleContactFormSubmitted } from '@api/lib/inngest/functions/contact-form-send';

const step = () => ({
  run: vi.fn(async (_id: string, fn: () => unknown) => fn()),
  sleep: vi.fn(async () => {}),
});
const suppressed = () =>
  new EmailSendError('E_RECIPIENT_SUPPRESSED', 'buyer@example.test is suppressed');

beforeEach(() => {
  vi.clearAllMocks();
  h.send.mockReset();
});

describe('sendUnlessSuppressed', () => {
  it('returns true when the mail went out', async () => {
    h.send.mockResolvedValue({ id: 'm1' });
    await expect(sendUnlessSuppressed(() => h.send(), { job: 'x' })).resolves.toBe(true);
  });

  it('returns false for a suppressed recipient and logs WITHOUT the address or provider message', async () => {
    h.send.mockRejectedValue(suppressed());
    await expect(sendUnlessSuppressed(() => h.send(), { job: 'x', storeId: 's1' })).resolves.toBe(
      false
    );
    const logged = JSON.stringify(h.warn.mock.calls);
    expect(logged).toContain('E_RECIPIENT_SUPPRESSED');
    expect(logged).not.toContain('buyer@example.test');
  });

  it.each([
    ['permanent', new EmailSendError('E_SENDER_NOT_VERIFIED', 'x')],
    ['validation', new EmailSendError('E_VALIDATION_ERROR', 'invalid email address')],
    ['rate limit', new EmailSendError('E_RATE_LIMIT_EXCEEDED', 'x')],
    ['temporary', new EmailSendError('E_UNKNOWN', 'x')],
    ['plain', new Error('boom')],
  ])('rethrows every other error untouched (%s)', async (_n, err) => {
    h.send.mockRejectedValue(err);
    await expect(sendUnlessSuppressed(() => h.send(), { job: 'x' })).rejects.toBe(err);
  });

  it('matches a real binding refusal end to end through sendMail', async () => {
    clearCfBindings();
    setCfBindings({
      EMAIL: {
        send: async () => {
          throw Object.assign(new Error('suppressed'), { code: 'E_RECIPIENT_SUPPRESSED' });
        },
      },
    });
    const err = await sendMail({
      from: 'a <a@ebda.app>',
      to: 'b@example.test',
      subject: 's',
    }).catch(e => e);
    expect(isSuppressedRecipientError(err)).toBe(true);
    await expect(
      sendUnlessSuppressed(
        () => sendMail({ from: 'a@ebda.app', to: 'b@example.test', subject: 's' }),
        {}
      )
    ).resolves.toBe(false);
  });

  it('a mail a person waits for (not wrapped) still throws the suppression, never reports success', async () => {
    h.send.mockRejectedValue(suppressed());
    await expect(Promise.resolve().then(() => h.send())).rejects.toBeInstanceOf(EmailSendError);
  });
});

describe('review-request job', () => {
  const event = { name: 'order/delivered', data: { orderId: 'o1', storeId: 's1' } };

  it('suppressed recipient: skipped, order NOT stamped, no throw', async () => {
    h.send.mockRejectedValue(suppressed());
    await expect(h.handlers['review-request']({ event, step: step() })).resolves.toEqual({
      skipped: 'recipient-suppressed',
    });
    expect(h.stamp).not.toHaveBeenCalled();
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('buyer@example.test');
  });

  it('other permanent errors still throw (so they page)', async () => {
    h.send.mockRejectedValue(new EmailSendError('E_SENDER_NOT_VERIFIED', 'x'));
    await expect(h.handlers['review-request']({ event, step: step() })).rejects.toThrow();
    expect(h.stamp).not.toHaveBeenCalled();
  });

  it('a sent mail still stamps the order', async () => {
    h.send.mockResolvedValue(undefined);
    await expect(h.handlers['review-request']({ event, step: step() })).resolves.toMatchObject({
      sent: true,
    });
    expect(h.stamp).toHaveBeenCalledTimes(1);
  });
});

describe('contact-form-send job', () => {
  it('suppressed store address: finishes without throwing', async () => {
    h.targetMock.mockResolvedValue({ to: 'shop@example.test', isDemo: false, slug: 'shop' });
    h.send.mockRejectedValue(suppressed());
    await expect(
      handleContactFormSubmitted({
        event: {
          name: 'contact/form.submitted',
          data: { storeId: 's1', name: 'M', email: 'm@example.test', subject: 's', message: 'hi' },
        },
        step: { run: async <T>(_i: string, fn: () => Promise<T>) => fn() },
      })
    ).resolves.toBeUndefined();
    expect(h.error).not.toHaveBeenCalled();
  });
});
