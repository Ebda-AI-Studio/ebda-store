/**
 * SHOP-PHONE-AT-SETUP-1216, the API half: the contact number asked at setup is accepted by the create-store schema (blank = none, a
 * wrong number refused) and, when given, is saved as the store's PUBLIC contact phone through the same writer as the Store details
 * page (`StoreService.updateContactInfo`, the `phone` the storefront contact page shows). The private sign-up mobile is never saved
 * as the shop contact by the service itself: only what the merchant kept in the setup field is.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  count: vi.fn(),
  slug: vi.fn(),
  provision: vi.fn(),
  contact: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  runInStoreScope: (_id: string, fn: () => unknown) => fn(),
  withUser: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: { count: m.count },
      trustRequest: { findMany: async () => [] },
      user: {
        findUnique: async () => ({
          email: 'o@x.com',
          firstName: 'Omar',
          lastName: 'A',
          phone: '01012345678',
          storeId: null,
        }),
      },
    }),
}));
vi.mock('@api/lib/definer', () => ({ storeIdBySlug: m.slug }));
vi.mock('@api/services/provisioning.service', () => ({
  ProvisioningService: { provisionStore: m.provision },
}));
vi.mock('@api/services/store.service', () => ({
  bustStoreCaches: vi.fn(),
  StoreService: { applyLook: vi.fn(), updateContactInfo: m.contact },
}));
vi.mock('@api/services/setup-guide.service', () => ({ SetupGuideService: {} }));
vi.mock('@api/lib/store-scoped-read', () => ({ readInStoreContext: vi.fn() }));
vi.mock('@api/services/plan-limit.service', () => ({ assertOwnerMayCreateStore: vi.fn() }));
vi.mock('@api/services/billing/subscription-billing.service', () => ({
  loadPayablePlan: vi.fn(async (code: string) => ({
    plan: { code, isPublic: true },
    price: 349000,
  })),
  getSubscriptionBillingState: vi.fn(),
}));
vi.mock('@api/services/billing/trial-eligibility', () => ({
  ownerHasUsedTrial: vi.fn(async () => false),
  claimOwnerTrial: vi.fn(async () => ({ grant: true, owned: true })),
  releaseOwnerTrial: vi.fn(),
}));
vi.mock('@api/services/billing/go-live-gate', () => ({ assertStoreMayGoLive: vi.fn() }));
vi.mock('@api/services/store-creation-limit', () => ({
  assertStoreCreationBudget: vi.fn(),
  withStoreCreationLock: (_o: string, fn: () => unknown) => fn(),
}));

import { OnboardingService } from '@api/services/onboarding.service';
import { createStoreSchema } from '@api/routes/onboarding.schemas';

const base = { name: 'Shop', slug: 'my-shop' };

beforeEach(() => {
  for (const f of [m.count, m.slug, m.provision, m.contact]) f.mockReset();
  m.count.mockResolvedValue(0);
  m.slug.mockResolvedValue(null);
  m.provision.mockResolvedValue({ store: { id: 'new-store' } });
  m.contact.mockResolvedValue({});
});

describe('create-store schema: the shop contact number', () => {
  it('accepts a real number (normalised), treats blank as none, refuses a wrong one', () => {
    const ok = createStoreSchema.parse({ ...base, contactPhone: '010 1234 5678' });
    expect(ok.contactPhone).toMatch(/1012345678$/);
    expect(createStoreSchema.parse({ ...base, contactPhone: '' }).contactPhone).toBeUndefined();
    expect(createStoreSchema.parse(base).contactPhone).toBeUndefined();
    expect(() => createStoreSchema.parse({ ...base, contactPhone: 'call me' })).toThrow();
  });
});

describe('OnboardingService.createStore: the shop contact number', () => {
  it('saves it as the store public contact phone, after the store exists', async () => {
    const out = await OnboardingService.createStore(
      { userId: 'u1' },
      { ...base, contactPhone: '+201012345678' }
    );
    expect(m.contact).toHaveBeenCalledWith('new-store', { phone: '+201012345678' });
    expect(m.provision.mock.invocationCallOrder[0]).toBeLessThan(
      m.contact.mock.invocationCallOrder[0]
    );
    expect(out.contactSaved).toBe(true);
  });

  it('no number kept at setup: nothing is saved, and the private sign-up mobile is never published by itself', async () => {
    const out = await OnboardingService.createStore({ userId: 'u1' }, base);
    expect(m.contact).not.toHaveBeenCalled();
    expect(out.contactSaved).toBeUndefined();
    expect(m.provision).toHaveBeenCalledWith(
      expect.not.objectContaining({ phone: expect.anything() })
    );
  });

  it('a failed save never fails the store: it is reported as not saved', async () => {
    m.contact.mockRejectedValueOnce(new Error('write failed'));
    const out = await OnboardingService.createStore(
      { userId: 'u1' },
      { ...base, contactPhone: '+201012345678' }
    );
    expect(out.store).toEqual({ id: 'new-store' });
    expect(out.contactSaved).toBe(false);
  });
});
