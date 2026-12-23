/**
 * Register row 3426 (finding 47): the low-stock mail goes to the store OWNER, so it must not end with the customer line
 * "Questions? Email us at <the owner's own address>", and it must not say stock "dropped below" the level when stock
 * equal to the level also triggers it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaStoreFindUnique } = vi.hoisted(() => ({ prismaStoreFindUnique: vi.fn() }));

vi.mock('@ebda/database', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: Record<string, any> = { prisma: { store: { findUnique: prismaStoreFindUnique } } };
  mod.withStore = (_id: string, fn: (tx: unknown) => unknown) => fn(mod.prisma);
  return mod;
});
vi.mock('@api/lib/demo-store', () => ({ isDemoStore: async () => false }));
vi.mock('@api/services/store-mailer.service', () => ({
  StoreMailer: { sendBrandedEmail: vi.fn().mockResolvedValue({ id: 'em_test' }) },
}));
vi.mock('@api/config', () => ({
  config: {
    webUrl: 'https://store.test',
    adminUrl: 'https://admin.test',
    smtpFromEmail: 'noreply@test.com',
  },
}));

import { EmailService, renderBrandedShell } from '@api/services/email.service';
import { lowStockAlertTemplate } from '@api/services/email-templates/low-stock-alert';

const items = [
  { productId: 'p1', name: 'Shirt', nameAr: 'قميص', inventory: 5, lowStockThreshold: 5 },
];

describe('owner low-stock mail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaStoreFindUnique.mockResolvedValue({
      id: 's1',
      name: 'Shop',
      nameAr: null,
      logo: null,
      theme: null,
      look: null,
      template: null,
      email: 'owner@shop.test',
      phone: null,
      address: null,
      domain: null,
      emailSenderLocalPart: 'noreply',
      emailDomainStatus: null,
      settings: {},
    });
  });

  it.each(['en', 'ar'] as const)('ends without the customer contact line (%s)', async lang => {
    const { StoreMailer } = await import('@api/services/store-mailer.service');
    await EmailService.sendLowStockAlert(
      's1',
      { to: 'owner@shop.test', items, storeName: 'Shop', adminUrl: 'https://admin.test' },
      lang
    );
    const html: string = vi.mocked(StoreMailer.sendBrandedEmail).mock.calls[0][1].html;
    expect(html).not.toContain('Questions? Email us at');
    expect(html).not.toContain('عندك سؤال');
    expect(html).not.toContain('mailto:owner@shop.test');
  });

  // the admin has no page at /inventory or /gold-rates: both live under the store
  it('the button opens this store’s inventory page', async () => {
    const { StoreMailer } = await import('@api/services/store-mailer.service');
    await EmailService.sendLowStockAlert(
      's1',
      { to: 'owner@shop.test', items, storeName: 'Shop', adminUrl: 'https://admin.test' },
      'en'
    );
    const html: string = vi.mocked(StoreMailer.sendBrandedEmail).mock.calls[0][1].html;
    expect(html).toContain('href="https://admin.test/stores/s1/inventory"');
  });

  it('the gold-rate button opens this store’s gold rates page', async () => {
    const { StoreMailer } = await import('@api/services/store-mailer.service');
    await EmailService.sendGoldRateNotice(
      's1',
      'warning',
      { to: 'owner@shop.test', storeName: 'Shop', adminUrl: 'https://admin.test' },
      'en'
    );
    const html: string = vi.mocked(StoreMailer.sendBrandedEmail).mock.calls[0][1].html;
    expect(html).toContain('href="https://admin.test/stores/s1/gold-rates"');
  });

  it('a customer mail keeps the contact line', () => {
    const html = renderBrandedShell('<p>x</p>', {
      name: 'Shop',
      email: 'owner@shop.test',
      defaultLanguage: 'en',
    });
    expect(html).toContain('Questions? Email us at');
  });

  it.each(['en', 'ar'] as const)(
    'does not claim stock "dropped below" when equal counts (%s)',
    lang => {
      const body = lowStockAlertTemplate[lang]({ items, storeName: 'Shop', adminUrl: 'https://a' });
      expect(body).not.toMatch(/dropped below|انخفضت عن/);
      expect(body).toMatch(lang === 'en' ? /at or below/ : /أو نزل عنه/);
    }
  );
});
