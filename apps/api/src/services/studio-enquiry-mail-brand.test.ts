import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BRAND } from '@ebda/shared';

const sent: Array<{ from: string; to: unknown; subject: string; html: string }> = [];
const queued: Array<{ options: Record<string, unknown> }> = [];
vi.mock('./mail-transport', () => ({
  sendMail: async (m: { from: string; to: unknown; subject: string; html: string }) => {
    sent.push(m);
    return { id: 'x' };
  },
  isMailTransportConfigured: () => true,
}));
vi.mock('./email-queue.service', () => ({
  emailQueue: {
    enqueue: async (_s: unknown, options: Record<string, unknown>) => {
      queued.push({ options });
      return 'q1';
    },
  },
}));

import { EmailService } from './email.service';

const PRODUCT_EN = BRAND.product.nameEn;
const PRODUCT_AR = BRAND.product.nameAr;
const POWERED = /Powered by|مدعوم من/;
const year = new Date().getFullYear();

const enquiry = {
  requestId: 'REF-TEST',
  name: 'Test Visitor',
  phone: '+201000000000',
  phoneDisplay: '0100 000 0000',
  email: 'visitor@example.test',
  topicLabel: 'A website',
  message: 'Hello there',
};

beforeEach(() => {
  sent.length = 0;
  queued.length = 0;
});

describe('studio enquiry mail speaks for the company', () => {
  it('the enquiry to the studio inbox: studio header, copyright, From; no Powered by; no product name', async () => {
    await EmailService.sendContactEnquiry({ ...enquiry, lang: 'en' });
    const m = sent[0];
    expect(m.from.startsWith(`${BRAND.name} <`)).toBe(true);
    expect(m.html).toContain(`<title>${BRAND.name}</title>`);
    expect(m.html).toContain(`>${BRAND.name}</div>`);
    expect(m.html).toContain(`© ${year} ${BRAND.name}</p>`);
    expect(m.html).not.toMatch(POWERED);
    expect(m.html).not.toContain(PRODUCT_EN);
    expect(m.from).not.toContain(PRODUCT_EN);
  });

  it.each(['en', 'ar'] as const)('the visitor receipt (%s): same rules', async lang => {
    await EmailService.sendContactEnquiryReceipt('visitor@example.test', {
      name: 'Test Visitor',
      requestId: 'REF-TEST',
      lang,
    });
    const m = sent[0];
    const name = lang === 'ar' ? BRAND.nameAr : BRAND.name;
    expect(m.from.startsWith(`${BRAND.name} <`)).toBe(true);
    expect(m.html).toContain(`<title>${name}</title>`);
    expect(m.html).toContain(`>${name}</div>`);
    expect(m.html).toContain(`© ${year} ${name}</p>`);
    expect(m.html).not.toMatch(POWERED);
    expect(m.html).not.toContain(PRODUCT_EN);
    expect(m.html).not.toContain(PRODUCT_AR);
    expect(m.from).not.toContain(PRODUCT_EN);
  });

  it('the Arabic page enquiry (internal mail stays English) still carries the company', async () => {
    await EmailService.sendContactEnquiry({ ...enquiry, lang: 'ar' });
    expect(sent[0].html).toContain(`© ${year} ${BRAND.name}</p>`);
    expect(sent[0].html).not.toContain(PRODUCT_EN);
  });

  it('another platform mail is unchanged: product header, copyright, Powered by, product From', async () => {
    await EmailService.sendAdminRefund({ to: 'owner@example.test', orderNumber: '1', amount: 100 });
    const o = queued[0].options as { html: string; fromName?: string };
    expect(o.fromName).toBeUndefined();
    // the platform default language is Arabic
    expect(o.html).toContain(`© ${year} ${PRODUCT_AR}</p>`);
    expect(o.html).toContain(`مدعوم من ${PRODUCT_AR}`);
  });
});
