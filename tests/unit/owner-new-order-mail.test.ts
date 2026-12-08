import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const owners: Record<string, { email: string; emailVerified: boolean; status: string }> = {
  'store-a': { email: 'a-owner@example.com', emailVerified: true, status: 'active' },
  'store-b': { email: 'b-owner@example.com', emailVerified: true, status: 'active' },
};
const sendMock = vi.fn();
vi.mock('@ebda/database', () => ({
  withStore: async (storeId: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => ({ owner: owners[storeId] ?? null }) } }),
}));
vi.mock('../../apps/api/src/services/email.service', () => ({
  EmailService: { sendOwnerNewOrder: (...a: unknown[]) => sendMock(...a) },
}));
vi.mock('../../apps/api/src/config', () => ({ config: { adminUrl: 'https://admin.test/' } }));
// An in-memory SET NX / DEL, the two calls the once-per-order claim makes on the strongly consistent store.
const claims = new Set<string>();
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    getClient: () => ({
      set: async (k: string) => (claims.has(k) ? null : (claims.add(k), 'OK')),
      del: async (k: string) => claims.delete(k),
    }),
  },
}));

import {
  ownerNewOrderRecipient,
  sendOwnerNewOrderMail,
} from '../../apps/api/src/lib/owner-new-order-mail';
import { ownerNewOrderTemplate } from '../../apps/api/src/services/email-templates/owner-new-order';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const order = { id: 'o1', orderNumber: 'EB-1001', total: 125050, currency: 'EGP' };
const send = (storeId: string, settings: unknown, o = order) =>
  sendOwnerNewOrderMail({ storeId, storeName: 'Demo', settings, order: o, lang: 'ar' });

beforeEach(() => {
  sendMock.mockReset();
  claims.clear();
});

describe('once per order', () => {
  it('the job run twice (or a second event for the same order) sends one email', async () => {
    expect(await send('store-a', { emailMeNewOrders: true })).toEqual({ sent: true });
    expect(await send('store-a', { emailMeNewOrders: true })).toEqual({ sent: false });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
  it('a crash after the send: the retried step finds the claim and sends nothing more', async () => {
    await send('store-a', { emailMeNewOrders: true }); // the send went out, the step never reported back
    await send('store-a', { emailMeNewOrders: true }); // Inngest retries the step
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
  it('a send that FAILS gives the claim back, so the retry delivers (and the failure reaches the job, not the order)', async () => {
    sendMock.mockRejectedValueOnce(new Error('queue down'));
    await expect(send('store-a', { emailMeNewOrders: true })).rejects.toThrow('queue down');
    expect(await send('store-a', { emailMeNewOrders: true })).toEqual({ sent: true });
    expect(sendMock).toHaveBeenCalledTimes(2);
  });
  it('another order of the same shop, and the same order id in another shop, each get their own mail', async () => {
    await send('store-a', { emailMeNewOrders: true });
    await send('store-a', { emailMeNewOrders: true }, { ...order, id: 'o9', orderNumber: 'EB-9' });
    await send('store-b', { emailMeNewOrders: true });
    expect(sendMock).toHaveBeenCalledTimes(3);
  });
});

describe('an InstaPay order that is not paid yet', () => {
  const d = { ...order, storeName: 'Demo', orderUrl: 'https://admin.test/stores/s/orders/o1' };
  it.each(['ar', 'en'] as const)('%s: says it is waiting, never that it is paid', lang => {
    const text =
      ownerNewOrderTemplate.subject({ ...d, awaitingPayment: true }, lang) +
      ownerNewOrderTemplate.content({ ...d, awaitingPayment: true }, lang);
    expect(text).toMatch(lang === 'ar' ? /مستني الدفع/ : /waiting for payment/);
    expect(text).toMatch(lang === 'ar' ? /لسه مستني التأكيد/ : /not confirmed yet/);
    expect(text).not.toMatch(lang === 'ar' ? /(?<!ما )اتدفع|مدفوع/ : /\bpaid\b/i);
  });
  it('the flag reaches the mail', async () => {
    await sendOwnerNewOrderMail({
      storeId: 'store-a',
      storeName: 'Demo',
      settings: { emailMeNewOrders: true },
      order,
      lang: 'en',
      awaitingPayment: true,
    });
    expect(sendMock.mock.calls[0][0].awaitingPayment).toBe(true);
  });
  it('the InstaPay order is mailed when it is placed, and a failing mail is only logged', () => {
    const s = src('apps/api/src/services/payment-providers/instapay.service.ts');
    expect(s).toContain('awaitingPayment: true');
    expect(s).toContain("'[instapay] owner new-order mail failed'");
  });
});

describe('who gets the new-order email', () => {
  const owner = { email: ' Me@Example.com ', emailVerified: true, status: 'active' };
  it('only when the setting is on; absent or an explicit off stays as it is', () => {
    expect(ownerNewOrderRecipient({ emailMeNewOrders: true }, owner)).toBe('Me@Example.com');
    expect(ownerNewOrderRecipient({}, owner)).toBeNull();
    expect(ownerNewOrderRecipient({ emailMeNewOrders: false }, owner)).toBeNull();
    expect(ownerNewOrderRecipient(null, owner)).toBeNull();
  });
  it('only the owner confirmed address', () => {
    expect(
      ownerNewOrderRecipient({ emailMeNewOrders: true }, { ...owner, emailVerified: false })
    ).toBeNull();
    expect(
      ownerNewOrderRecipient({ emailMeNewOrders: true }, { ...owner, status: 'suspended' })
    ).toBeNull();
    expect(ownerNewOrderRecipient({ emailMeNewOrders: true }, null)).toBeNull();
  });
  it('one email per order: the invoice address that is the same address already gets one', () => {
    expect(
      ownerNewOrderRecipient({ emailMeNewOrders: true, orderInvoiceEmail: 'me@example.com' }, owner)
    ).toBeNull();
    expect(
      ownerNewOrderRecipient(
        { emailMeNewOrders: true, orderInvoiceEmail: 'books@example.com' },
        owner
      )
    ).toBe('Me@Example.com');
  });
});

describe('two shops', () => {
  it('a shop with the setting mails its OWN owner about its OWN order; a shop without it mails nobody', async () => {
    expect(await send('store-a', { emailMeNewOrders: true })).toEqual({ sent: true });
    expect(await send('store-b', { defaultLanguage: 'ar' })).toEqual({ sent: false });
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [data] = sendMock.mock.calls[0];
    expect(data.to).toBe('a-owner@example.com');
    expect(data.orderUrl).toBe('https://admin.test/stores/store-a/orders/o1');
  });
  it('both on: each owner only ever gets the mail of their own shop, never a shopper', async () => {
    await send('store-a', { emailMeNewOrders: true });
    await send(
      'store-b',
      { emailMeNewOrders: true },
      { ...order, id: 'o2', orderNumber: 'EB-2002' }
    );
    const sent = sendMock.mock.calls.map(c => [c[0].to, c[0].orderUrl]);
    expect(sent).toEqual([
      ['a-owner@example.com', 'https://admin.test/stores/store-a/orders/o1'],
      ['b-owner@example.com', 'https://admin.test/stores/store-b/orders/o2'],
    ]);
  });
});

describe('the email', () => {
  const d = { ...order, storeName: 'Demo <b>', orderUrl: 'https://admin.test/stores/s/orders/o1' };
  it.each(['ar', 'en'] as const)(
    '%s: subject has the number and the total with its currency; the button opens the order',
    lang => {
      const subject = ownerNewOrderTemplate.subject(d, lang);
      expect(subject).toContain('EB-1001');
      expect(subject).toMatch(/1[,٬.]?250[.,٫]50/);
      expect(subject).toMatch(lang === 'ar' ? /ج\.م/ : /EGP/);
      const html = ownerNewOrderTemplate.content(d, lang);
      expect(html).toContain('href="https://admin.test/stores/s/orders/o1" class="button"');
      expect((html.match(/class="button"/g) ?? []).length).toBe(1);
      expect(html).not.toContain('<b>');
    }
  );
});

describe('wiring', () => {
  it('the order fan-out has the step, a new shop is created with the setting on, and the first-order mail opens the order', () => {
    expect(src('apps/api/src/lib/inngest/functions/order-created.ts')).toContain(
      "'send-owner-new-order-mail'"
    );
    expect(src('apps/api/src/services/onboarding.service.ts')).toContain('emailMeNewOrders: true');
    expect(src('apps/api/src/services/lifecycle-emails.service.ts')).toContain(
      '/orders/${opts.orderId}'
    );
    expect(src('apps/api/src/lib/public-store-settings.ts')).not.toContain('emailMeNewOrders');
  });
});
