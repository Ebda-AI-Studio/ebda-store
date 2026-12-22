/**
 * Register row 3291: a real lifecycle mail ended with "© 2026 Ebda Store / Powered by Ebda Store". The first fix (#1355)
 * was a flag two senders set, so every other platform mail kept the doubled name. This file sends EVERY platform mail
 * through its real sender, in Arabic and English, and reads the footer. A new sender must be added here or the coverage
 * tests go red. Store mail (merchant and shopper templates) is checked in email-client-safe-layout.test.ts.
 *
 * Mutation: `hidePowered = store.hidePoweredBy` in renderBrandedShell turns the lifecycle, weekly summary, new order,
 * refund, passkey, legal, duplicate signup and closed store cases red.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BRAND, LIFECYCLE_EMAIL_KINDS } from '@ebda/shared';

const { sent } = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('@api/services/mail-transport', () => ({
  sendMail: async (m: { html: string }) => {
    sent.push(m.html);
    return { id: 'x' };
  },
  isMailTransportConfigured: () => true,
  SKIPPED_UNDELIVERABLE_ID: 'skipped-undeliverable',
}));
vi.mock('@api/services/email-queue.service', () => ({
  emailQueue: {
    enqueue: async (_storeId: unknown, options: { html: string }) => {
      sent.push(options.html);
      return 'q1';
    },
  },
}));

import { config } from '@api/config';
import { EmailService } from '@api/services/email.service';
import * as platformMailer from '@api/services/platform-mailer';

type Lang = 'en' | 'ar';
type Send = (lang: Lang, studio: boolean) => Promise<void>;

const to = 'someone@example.test';
const who = { email: to, name: 'Test Person' };
const code = { ...who, code: '123456', expiresInMinutes: 10 };
const links = {
  products: 'https://a.test/p',
  payment: 'https://a.test/pay',
  storefront: 'https://a.test/s',
  billing: 'https://a.test/b',
  dashboard: 'https://a.test/d',
};
const enquiry = {
  requestId: 'REF-TEST',
  name: 'Test Person',
  phone: '+201000000000',
  phoneDisplay: '0100 000 0000',
  email: to,
  topicLabel: 'A website',
  message: 'Hello there',
};

/** EmailService methods that go out through `sendPlatform`. */
const PLATFORM_SENDS: Record<string, Send> = {
  sendLifecycleEmail: async lang => {
    for (const kind of LIFECYCLE_EMAIL_KINDS) {
      await EmailService.sendLifecycleEmail(
        { to, kind, storeName: 'Demo', links, unsubscribeUrl: 'https://a.test/u' },
        lang
      );
    }
  },
  sendWeeklySummary: lang =>
    EmailService.sendWeeklySummary(
      {
        to,
        storeName: 'Demo',
        orders: 3,
        delivered: 2,
        waiting: 1,
        currency: 'EGP',
        dashboardUrl: 'https://a.test/d',
        unsubscribeUrl: 'https://a.test/u',
      },
      lang
    ),
  sendOwnerNewOrder: lang =>
    EmailService.sendOwnerNewOrder(
      {
        to,
        orderNumber: 'EB-1',
        total: 1000,
        currency: 'EGP',
        storeName: 'Demo',
        orderUrl: 'https://a.test/o',
      },
      lang
    ),
  sendAdminRefund: () => EmailService.sendAdminRefund({ to, orderNumber: '1', amount: 100 }),
  sendContactEnquiry: lang => EmailService.sendContactEnquiry({ ...enquiry, lang }),
  sendContactEnquiryReceipt: lang =>
    EmailService.sendContactEnquiryReceipt(to, { name: 'Test Person', requestId: 'REF', lang }),
};

/** Every `send*` export of platform-mailer. */
const ACCOUNT_SENDS: Record<string, Send> = {
  sendMerchantVerificationEmail: (lang, studio) =>
    platformMailer.sendMerchantVerificationEmail(
      { ...who, verificationUrl: 'https://a.test/v', expiresInHours: 24 },
      lang,
      studio
    ),
  sendMerchantDuplicateSignupNotice: lang =>
    platformMailer.sendMerchantDuplicateSignupNotice(who, lang),
  sendMerchantPasswordResetEmail: (lang, studio) =>
    platformMailer.sendMerchantPasswordResetEmail(
      { ...who, resetUrl: 'https://a.test/r', expiresInMinutes: 30 },
      lang,
      studio
    ),
  sendStaffInviteEmail: (lang, studio) =>
    platformMailer.sendStaffInviteEmail(
      {
        ...who,
        storeName: 'Demo',
        loginUrl: 'https://a.test/l',
        setPasswordUrl: null,
        expiresInMinutes: 30,
      },
      lang,
      studio
    ),
  sendFactorAddedNoticeEmail: (lang, studio) =>
    platformMailer.sendFactorAddedNoticeEmail({ ...who, factor: 'totp' }, lang, studio),
  sendCredentialChangeNoticeEmail: lang =>
    platformMailer.sendCredentialChangeNoticeEmail({ ...who, change: 'mfa_disabled' }, lang),
  sendRecoveryCodesChangedNoticeEmail: (lang, studio) =>
    platformMailer.sendRecoveryCodesChangedNoticeEmail(who, lang, studio),
  sendChatMemberAddedEmail: lang =>
    platformMailer.sendChatMemberAddedEmail(
      { ...who, workspaceName: 'Demo', chatUrl: 'https://a.test/c' },
      lang
    ),
  sendLoginCodeEmail: lang => platformMailer.sendLoginCodeEmail(code, lang),
  sendFactorEnrolCodeEmail: (lang, studio) =>
    platformMailer.sendFactorEnrolCodeEmail(code, lang, studio),
  // The cancel mail rejects unless it really left, so it goes out as in production, caught at the raw platform send.
  sendMfaRecoveryEmail: async lang => {
    const env = config as { nodeEnv: string };
    const nodeEnv = env.nodeEnv;
    env.nodeEnv = 'production';
    const raw = vi.spyOn(EmailService, 'sendPlatformRaw').mockImplementation(async mail => {
      sent.push(mail.html);
      return { id: 'x' };
    });
    try {
      await platformMailer.sendMfaRecoveryEmail(
        { ...code, purpose: 'cancel', expiresInMinutes: 24 * 60 },
        lang
      );
    } finally {
      env.nodeEnv = nodeEnv;
      raw.mockRestore();
    }
  },
  sendPasskeyNoticeEmail: lang =>
    platformMailer.sendPasskeyNoticeEmail(
      { ...who, kind: 'added', passkeyName: 'Laptop', at: '2026-12-21T10:00:00.000Z' },
      lang
    ),
  sendLegalNoticeEmail: () =>
    platformMailer.sendLegalNoticeEmail({
      ...who,
      title: { ar: 'شروط الخدمة', en: 'Terms of service' },
      summary: { ar: 'عدّلنا الرسوم.', en: 'We changed the fees.' },
      effectiveOn: { ar: '20 نوفمبر 2026', en: '20 November 2026' },
      url: { ar: 'https://a.test/terms', en: 'https://a.test/en/terms' },
    }),
  sendClosedStorePurgeNoticeEmail: () =>
    platformMailer.sendClosedStorePurgeNoticeEmail({
      email: to,
      storeName: 'Demo',
      purgeAt: new Date('2027-01-01T00:00:00Z'),
    }),
};

beforeEach(() => {
  sent.length = 0;
  platformMailer.clearCapturedMail();
});

describe('every platform mail is covered here', () => {
  it('EmailService: each method that calls sendPlatform', () => {
    const service = EmailService as unknown as Record<string, unknown>;
    const senders = Object.getOwnPropertyNames(EmailService).filter(
      name => typeof service[name] === 'function' && /\.sendPlatform\(/.test(String(service[name]))
    );
    expect(senders.sort()).toEqual(Object.keys(PLATFORM_SENDS).sort());
  });

  it('platform-mailer: each exported send*', () => {
    const senders = Object.keys(platformMailer).filter(name => name.startsWith('send'));
    expect(senders.sort()).toEqual(Object.keys(ACCOUNT_SENDS).sort());
  });
});

describe('the footer of a platform mail names us once', () => {
  const cases = Object.entries({ ...PLATFORM_SENDS, ...ACCOUNT_SENDS }).flatMap(([name, send]) =>
    (['en', 'ar'] as const).flatMap(lang =>
      [false, true].map(studio => [name, lang, studio, send] as const)
    )
  );

  it.each(cases)('%s (%s, studio sender: %s)', async (name, lang, studio, send) => {
    await send(lang, studio);
    const mails = [...sent, ...platformMailer.getCapturedMail().map(m => m.html)];
    expect(mails).toHaveLength(name === 'sendLifecycleEmail' ? LIFECYCLE_EMAIL_KINDS.length : 1);
    for (const html of mails) {
      const start = html.indexOf('class="footer"');
      expect(start).toBeGreaterThan(-1);
      const footer = html.slice(start).replace(/<[^>]*>/g, ' ');
      expect(footer).not.toMatch(/Powered by|مدعوم من/);
      // The copyright line: "Ebda Store" / "Ebda AI Studio" or the Arabic names, once.
      expect(footer.match(/Ebda|ابدأ/g)).toHaveLength(1);
      const names = [BRAND.name, BRAND.nameAr, BRAND.product.nameEn, BRAND.product.nameAr];
      expect(names.some(n => footer.includes(`${new Date().getFullYear()} ${n}`))).toBe(true);
    }
  });
});
