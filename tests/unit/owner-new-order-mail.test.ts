import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMock = vi.fn();
const account = vi.fn();
const stores: Record<string, { name: string; settings: unknown; ownerId: string }> = {};
const orders: Record<string, Record<string, unknown>> = {};
vi.mock('@ebda/database', () => ({
  withStore: async (storeId: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => stores[storeId] ?? null } }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    order: {
      findFirst: async (q: { where: { id: string; storeId: string } }) =>
        orders[`${q.where.storeId}/${q.where.id}`] ?? null,
    },
  }),
}));
vi.mock('../../apps/api/src/lib/store-operational', () => ({
  storeOperational: async (id: string) => id !== 'store-paused',
}));
const staffMade = vi.fn(async (..._a: unknown[]) => false);
vi.mock('../../apps/api/src/lib/definer', () => ({
  auditLogExists: (...a: unknown[]) => staffMade(...a),
}));
vi.mock('../../apps/api/src/lib/identity-client', () => ({
  getAccountState: (...a: unknown[]) => account(...a),
}));
vi.mock('../../apps/api/src/services/email.service', () => ({
  EmailService: { sendOwnerNewOrder: (...a: unknown[]) => sendMock(...a) },
}));
vi.mock('../../apps/api/src/config', () => ({ config: { adminUrl: 'https://admin.test/' } }));

import {
  ownerNewOrderRecipient,
  sendOwnerNewOrderMail,
} from '../../apps/api/src/lib/owner-new-order-mail';
import { ownerNewOrderTemplate } from '../../apps/api/src/services/email-templates/owner-new-order';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const order = { id: 'o1', orderNumber: 'EB-1001', total: 125050, currency: 'EGP' };
const send = (storeId: string) => sendOwnerNewOrderMail({ storeId, orderId: 'o1' });
const put = (storeId: string, settings: unknown, o: Record<string, unknown> = {}) => {
  stores[storeId] = { name: 'Demo', settings, ownerId: `owner-of-${storeId}` };
  orders[`${storeId}/o1`] = { ...order, status: 'pending', createdAt: new Date(), ...o };
};

beforeEach(() => {
  sendMock.mockReset();
  account.mockReset();
  account.mockImplementation(async (id: string) => ({
    email: `${id}@example.com`,
    emailVerified: true,
    status: 'active',
  }));
});

// The whole path (event, Workflow, queue, one mail per order) runs in apps/api/workers-test/owner-new-order-mail.test.ts.
describe('what is read at send time', () => {
  it("sends to this shop's owner, with this order's number, total and link", async () => {
    put('store-a', { emailMeNewOrders: true, defaultLanguage: 'en' });
    expect(await send('store-a')).toEqual({ sent: true });
    expect(sendMock.mock.calls[0]).toEqual([
      {
        to: 'owner-of-store-a@example.com',
        orderNumber: 'EB-1001',
        total: 125050,
        currency: 'EGP',
        storeName: 'Demo',
        orderUrl: 'https://admin.test/stores/store-a/orders/o1',
        awaitingPayment: false,
      },
      'en',
    ]);
  });
  it('an outage is never taken for "no mail wanted": a failed read and a missing order throw, so the job runs again', async () => {
    put('store-a', { emailMeNewOrders: true });
    account.mockRejectedValueOnce(new Error('identity down'));
    await expect(send('store-a')).rejects.toThrow('identity down');
    delete orders['store-a/o1'];
    await expect(send('store-a')).rejects.toThrow('not found');
    expect(sendMock).not.toHaveBeenCalled();
  });
  it('a shop without the setting sends nothing and does not ask for the owner', async () => {
    put('store-old', { defaultLanguage: 'ar' });
    expect(await send('store-old')).toEqual({ sent: false });
    expect(account).not.toHaveBeenCalled();
  });
  it.each([
    [
      'an order from before last week (a cash order marked paid late)',
      'store-a',
      { createdAt: new Date(Date.now() - 8 * 86_400_000) },
    ],
    ['a cancelled order', 'store-a', { status: 'cancelled' }],
    ['a paused shop', 'store-paused', {}],
  ])('%s: no mail', async (_name, storeId, o) => {
    put(storeId, { emailMeNewOrders: true }, o);
    expect(await send(storeId)).toEqual({ sent: false });
    expect(sendMock).not.toHaveBeenCalled();
  });
  it('an order typed in by the shop itself: no mail, also when it is paid later; a failed look-up sends', async () => {
    put('store-a', { emailMeNewOrders: true });
    staffMade.mockResolvedValueOnce(true);
    expect(await send('store-a')).toEqual({ sent: false });
    expect(staffMade).toHaveBeenCalledWith('order.admin_created', 'order', 'o1');
    staffMade.mockRejectedValueOnce(new Error('d1 down'));
    expect(await send('store-a')).toEqual({ sent: true });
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
  it('the order status decides it, and an equal invoice address does not silence it (no invoice exists yet)', async () => {
    put(
      'store-a',
      { emailMeNewOrders: true, orderInvoiceEmail: 'owner-of-store-a@example.com' },
      { status: 'awaiting_payment_confirmation' }
    );
    expect(await send('store-a')).toEqual({ sent: true });
    expect(sendMock.mock.calls[0][0].awaitingPayment).toBe(true);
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
  it('the first-order mail opens the order, the setting is never public', () => {
    expect(src('apps/api/src/services/lifecycle-emails.service.ts')).toContain(
      '/orders/${opts.orderId}'
    );
    expect(src('apps/api/src/lib/public-store-settings.ts')).not.toContain('emailMeNewOrders');
  });
});
