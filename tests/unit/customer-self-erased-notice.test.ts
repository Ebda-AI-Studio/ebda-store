/**
 * ERASE-NOTICE-1221 (row 3370): a shopper who erases their own account makes the merchant hear about it, in the bell and by email,
 * in the store's language, and the notice never says who it was.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: null as null | {
    name: string;
    settings: unknown;
    owner: { email: string } | null;
  },
  ownerDown: false,
  storeDown: false,
  notifyStore: vi.fn(),
  sendCustomerSelfErased: vi.fn(async (..._a: unknown[]) => undefined),
  eraseAccount: vi.fn(async (..._a: unknown[]) => ({
    crmChecked: true,
    crmRowsScrubbed: 0,
    crmAmbiguous: true,
  })),
  waited: [] as Array<Promise<unknown>>,
}));

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/database')>()),
  prisma: {},
  withStore: async (_storeId: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: {
        findUnique: async ({ select }: { select: Record<string, unknown> }) => {
          if (h.storeDown) throw new Error('store unreachable');
          if (select.owner && h.ownerDown) throw new Error('identity unreachable');
          return h.store;
        },
      },
    }),
}));
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), getClient: vi.fn(() => null) },
}));
vi.mock('@api/services/socket.service', () => ({ socketService: { notifyStore: h.notifyStore } }));
vi.mock('@api/services/email.service', () => ({
  EmailService: { sendCustomerSelfErased: h.sendCustomerSelfErased },
}));
vi.mock('@api/services/auth.service', () => ({
  AuthService: { eraseAccount: h.eraseAccount },
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: '' },
  eraseNeedsCrmReview: () => true,
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/security')>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/cf/bindings', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/cf/bindings')>()),
  cfWaitUntil: (p: Promise<unknown>) => void h.waited.push(p),
}));

import { notifyMerchantOfSelfErase } from '@api/lib/customer-self-erased-notify';
import authRoutes from '@api/routes/auth.routes';

const STORE_ID = 'store-1';
const EN =
  'A customer deleted their account. Their personal data was erased, and their orders were kept without a name for your accounts.';
const AR = 'عميل مسح حسابه. بياناته الشخصية اتمسحت، وطلباته اتحفظت من غير اسم للحسابات.';

beforeEach(() => {
  vi.clearAllMocks();
  h.waited.length = 0;
  h.ownerDown = false;
  h.storeDown = false;
  h.store = {
    name: 'Demo Store',
    settings: { defaultLanguage: 'ar' },
    owner: { email: 'owner@shop.example' },
  };
});

describe('notifyMerchantOfSelfErase', () => {
  it.each([
    ['ar', AR],
    ['en', EN],
  ] as const)('tells a store in %s with the approved words', async (language, message) => {
    h.store!.settings = { defaultLanguage: language };
    await notifyMerchantOfSelfErase(STORE_ID);
    expect(h.notifyStore).toHaveBeenCalledWith(
      STORE_ID,
      expect.objectContaining({ type: 'customer_self_erased', message })
    );
    expect(h.sendCustomerSelfErased).toHaveBeenCalledWith(STORE_ID, {
      to: 'owner@shop.example',
      storeName: 'Demo Store',
      language,
    });
  });

  it('still sends the email when the bell fails, and never throws when the email fails', async () => {
    h.notifyStore.mockImplementationOnce(() => {
      throw new Error('no socket');
    });
    h.sendCustomerSelfErased.mockRejectedValueOnce(new Error('mail is down'));
    await expect(notifyMerchantOfSelfErase(STORE_ID)).resolves.toBeUndefined();
    expect(h.sendCustomerSelfErased).toHaveBeenCalledTimes(1);
  });

  it('the bell still rings, in the store’s language, when the owner cannot be looked up', async () => {
    h.ownerDown = true;
    h.store!.settings = { defaultLanguage: 'en' };
    await expect(notifyMerchantOfSelfErase(STORE_ID)).resolves.toBeUndefined();
    expect(h.notifyStore).toHaveBeenCalledWith(STORE_ID, expect.objectContaining({ message: EN }));
    expect(h.sendCustomerSelfErased).not.toHaveBeenCalled();
  });

  it('the bell still rings when the store itself cannot be read', async () => {
    h.storeDown = true;
    await expect(notifyMerchantOfSelfErase(STORE_ID)).resolves.toBeUndefined();
    expect(h.notifyStore).toHaveBeenCalledTimes(1);
    expect(h.sendCustomerSelfErased).not.toHaveBeenCalled();
  });

  it('a store that is gone gets nothing', async () => {
    h.store = null;
    await notifyMerchantOfSelfErase(STORE_ID);
    expect(h.notifyStore).not.toHaveBeenCalled();
    expect(h.sendCustomerSelfErased).not.toHaveBeenCalled();
  });
});

describe('POST /auth/me/erase', () => {
  const erase = async (user: Record<string, unknown>) => {
    const layer = (
      authRoutes as unknown as {
        stack: Array<{
          route?: { path: string; stack: Array<{ handle: (...a: unknown[]) => unknown }> };
        }>;
      }
    ).stack.find(l => l.route?.path === '/me/erase');
    const handler = layer!.route!.stack.at(-1)!.handle;
    const next = vi.fn();
    const res = { json: vi.fn(), clearCookie: vi.fn() };
    await handler({ user, headers: {}, ip: '203.0.113.7' }, res, next);
    await Promise.all(h.waited);
    return { res, next };
  };

  it('a shopper: the merchant is told, and the notice carries no trace of the shopper', async () => {
    const { res, next } = await erase({
      userId: 'shopper-77',
      email: 'sara@shopper.example',
      role: 'customer',
      storeId: STORE_ID,
    });
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalled();
    expect(h.notifyStore).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify([h.notifyStore.mock.calls, h.sendCustomerSelfErased.mock.calls]);
    expect(sent).not.toMatch(/shopper/);
  });

  it('an erasure that was refused tells nobody', async () => {
    h.eraseAccount.mockRejectedValueOnce(new Error('open order'));
    const { next } = await erase({ userId: 'shopper-77', role: 'customer', storeId: STORE_ID });
    expect(next).toHaveBeenCalled();
    expect(h.waited).toHaveLength(0);
    expect(h.notifyStore).not.toHaveBeenCalled();
  });
});
