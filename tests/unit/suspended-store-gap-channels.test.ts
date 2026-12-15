/**
 * Register row 568 (Ruling SUSPEND-OUT-1), the channels the sibling suspended-store-* files do not drive:
 *  - a cart-recovery email already QUEUED when the store was suspended (deliverCartRecoveryEmail),
 *  - a campaign send request (requestCampaignSend, 423),
 *  - a newsletter broadcast (broadcastNewsletter, 423).
 * The real predicate runs (only the status lookup `lookupStore` is faked), so deleting the gate turns each refusal red.
 * Covered elsewhere (same suspended store, real entry points): SMS + push + WA events + marketing mail
 * (suspended-store-outbound), affiliate payout + push broadcast + cart sweep (suspended-store-payout-broadcast),
 * paid-order receipts (suspended-store-invoice). Counter-case here: an active store still sends.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
const h = vi.hoisted(() => {
  process.env.API_URL = 'https://api.test';
  process.env.CAMPAIGN_UNSUBSCRIBE_SECRET = 'unit-test-secret';
  process.env.CART_RESTORE_SECRET = 'unit-test-cart-restore-secret';
  return {
    status: { value: 'suspended' as string },
    cart: null as Row | null,
    sendMarketingEmail: vi.fn(async (..._a: unknown[]) => ({ id: 'msg_1' })),
    enqueue: vi.fn(async (..._a: unknown[]) => ({ ids: ['e'] })),
    storeDbReads: vi.fn(),
    ...(() => {
      const storeRow = {
        id: 'store-1',
        name: 'Nile Goods',
        nameAr: null,
        logo: null,
        email: 'owner@nile.test',
        phone: null,
        address: null,
        theme: null,
        settings: { defaultLanguage: 'en' },
        slug: 'nile',
        domain: null,
        emailSenderLocalPart: null,
        emailDomainStatus: null,
      };
      const sub = {
        id: 'sub1',
        email: 'sara@example.com',
        language: null,
        isActive: true,
        unsubscribedAt: null,
        consentScope: 'newsletter',
      };
      const finished: Row[] = [];
      const prisma = {
        abandonedCart: {
          findFirst: async () => h.cart,
          updateMany: async ({ data }: { data: Row }) => {
            finished.push(data);
            return { count: 1 };
          },
          count: async () => 0,
        },
        abandonedCartConfig: { findUnique: async () => ({ emailEnabled: true }) },
        store: { findUnique: async () => storeRow },
        newsletterSubscriber: { findMany: async () => [sub], count: async () => 0 },
        cartItem: { findMany: async () => [], count: async () => 1 },
        cartBundle: { findMany: async () => [], count: async () => 0 },
        campaignRecipient: { count: async () => 0, findMany: async () => [] },
        campaign: { findFirst: async () => null, findUnique: async () => null },
      };

      return { prisma, finished, storeRow, sub };
    })(),
  };
});
const STORE = 'store-1';
const { prisma, finished } = h;

vi.mock('@api/lib/definer', () => ({
  lookupStore: async (m: { id?: string }) =>
    h.status.value === 'active' ? { id: m.id, status: 'active' } : null,
}));

vi.mock('@ebda/database', () => ({
  prisma: h.prisma,
  Prisma: {},
  storeDirectory: async () => [],
  acrossStoresFlat: async () => [],
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: (_s: string, fn: (tx: unknown) => unknown) => fn(h.prisma),
  hasTenantContext: () => false,
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => {
    h.storeDbReads();
    return h.prisma;
  },
  storeRepo: async () => ({ backend: 'pg', db: h.prisma, writer: h.prisma }),
  storeWriter: async () => h.prisma,
  storeWritesToDo: async () => false,
  storeMoney: async () => null,
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { send: h.enqueue, createFunction: vi.fn() },
}));
vi.mock('@api/services/store-mailer.service', () => ({
  StoreMailer: { sendMarketingEmail: h.sendMarketingEmail, sendBrandedBatch: h.sendMarketingEmail },
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => true },
}));
vi.mock('@api/lib/campaign-send-pacer', () => ({ awaitCampaignSendSlot: async () => true }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { deliverCartRecoveryEmail } from '@api/services/cart-recovery-email.service';
import { requestCampaignSend } from '@api/services/campaign.service';
import { broadcastNewsletter } from '@api/services/newsletter-broadcast.service';
import { isPaidForReceipt } from '@api/lib/store-operational';

beforeEach(() => {
  vi.clearAllMocks();
  finished.length = 0;
  h.status.value = 'suspended';
  h.cart = {
    id: 'ac1',
    cartId: 'c1',
    status: 'pending',
    emailStatus: 'queued',
    customerEmail: 'Sara@Example.com',
    cartItems: [{ productName: 'Shirt', productImage: null, price: 25000, quantity: 1 }],
    cartTotal: 25000,
    recoveredAt: null,
    createdAt: new Date(),
  };
});

describe('suspended store refuses outbound (gap channels)', () => {
  it('cart recovery: a cart queued before the suspension is skipped, not mailed', async () => {
    const r = await deliverCartRecoveryEmail(STORE, 'ac1');
    expect(r).toEqual({ outcome: 'skipped', detail: 'store_not_active' });
    expect(h.sendMarketingEmail).not.toHaveBeenCalled();
    expect(finished).toContainEqual({ emailStatus: 'skipped', emailDetail: 'store_not_active' });
  });

  it('campaigns: a send request is refused with 423 STORE_NOT_OPERATIONAL and nothing is enqueued', async () => {
    await expect(requestCampaignSend(STORE, 'camp1')).rejects.toMatchObject({
      statusCode: 423,
      code: 'STORE_NOT_OPERATIONAL',
    });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('newsletter broadcast: refused with 423 STORE_NOT_OPERATIONAL before any subscriber read or send', async () => {
    await expect(
      broadcastNewsletter(STORE, { subject: 'Hi', html: '<p>hi</p>' })
    ).rejects.toMatchObject({ statusCode: 423, code: 'STORE_NOT_OPERATIONAL' });
    expect(h.storeDbReads).not.toHaveBeenCalled();
    expect(h.sendMarketingEmail).not.toHaveBeenCalled();
  });

  it('counter-test: an active store still gets its cart-recovery email', async () => {
    h.status.value = 'active';
    const r = await deliverCartRecoveryEmail(STORE, 'ac1');
    expect(r.outcome).toBe('sent');
    expect(h.sendMarketingEmail).toHaveBeenCalledTimes(1);
  });

  it('counter-test: receipts stay allowed for paid orders (completed, partially_refunded, disputed), not for unpaid', () => {
    for (const s of ['completed', 'partially_refunded', 'disputed'])
      expect(isPaidForReceipt(s)).toBe(true);
    for (const s of ['pending', 'cod_pending', 'failed', 'refunded', null, undefined])
      expect(isPaidForReceipt(s)).toBe(false);
  });
});
