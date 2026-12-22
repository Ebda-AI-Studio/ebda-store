/** The contact-page mail to a shop is written in the shop's language (register row 3500). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/config', () => ({
  config: {
    jwtSecret: 'x',
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    adminUrl: 'https://store.ebda.app',
    webUrl: 'https://store.ebda.app',
    apiUrl: 'https://api.ebda.app',
    nodeEnv: 'test',
  },
}));
const store = vi.hoisted(() => ({ settings: { defaultLanguage: 'ar' } as object }));
vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => store } }),
}));

import { EmailService } from '../../apps/api/src/services/email.service';

type Mail = { subject: string; content: string; language: string; replyTo: string };
const sent: Mail[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.spyOn(
    EmailService as unknown as { sendForStore: () => Promise<void> },
    'sendForStore'
  ).mockImplementation((async (_id: string, m: Mail) => {
    sent.push(m);
  }) as never);
});

const message = {
  name: 'Mona',
  email: 'mona@example.test',
  subject: 'Size <b>',
  message: 'Is it in M?',
};

describe('contact message to the shop', () => {
  it('is Arabic for an Arabic shop, with the shopper words escaped', async () => {
    store.settings = { defaultLanguage: 'ar' };
    await EmailService.sendStoreContactMessage('s1', 'shop@example.test', message);
    expect(sent[0]!.language).toBe('ar');
    expect(sent[0]!.subject).toBe('رسالة من صفحة التواصل: Size <b>');
    expect(sent[0]!.content).toContain('وصلتك رسالة من صفحة التواصل');
    expect(sent[0]!.content).not.toContain('New Contact Form');
    expect(sent[0]!.content).toContain('Size &lt;b&gt;');
    expect(sent[0]!.replyTo).toBe('mona@example.test');
  });
  it('stays English for an English shop', async () => {
    store.settings = { defaultLanguage: 'en' };
    await EmailService.sendStoreContactMessage('s1', 'shop@example.test', message);
    expect(sent[0]!.language).toBe('en');
    expect(sent[0]!.subject).toBe('Contact Form: Size <b>');
    expect(sent[0]!.content).toContain('New Contact Form Submission');
  });
});
