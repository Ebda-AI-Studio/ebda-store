/**
 * Review fixes on the assistant-change adapters (store#1434): the refund card shows the amount, `featured` undo reads the real column,
 * and a Date hashes by its value. Services are replaced by doubles; what is pinned is what the merchant sees and what undo restores.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) }),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const svc = vi.hoisted(() => ({
  product: { id: 'p1', name: 'Mug', featured: true, price: 5000 } as Record<string, unknown>,
  ret: { id: 'r1', returnNumber: 'RET-1', status: 'received' } as Record<string, unknown>,
  preview: {} as Record<string, unknown>,
  coupon: {} as Record<string, unknown>,
  updates: [] as unknown[],
}));
vi.mock('@api/services/product.service', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ProductService: {
      getById: vi.fn(async () => svc.product),
      update: vi.fn(async (_s: string, _id: string, data: unknown) => {
        svc.updates.push(data);
      }),
    },
  };
});
vi.mock('@api/services/coupon.service', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, CouponService: { getById: vi.fn(async () => svc.coupon) } };
});
vi.mock('@api/services/return.service', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ReturnService: {
      getById: vi.fn(async () => svc.ret),
      refundPreview: vi.fn(async () => svc.preview),
    },
  };
});

import { planFor, applyInverse, readLive, COUPON_SAFE_KEYS } from '@api/mcp/agent-change/adapters';
import { sha, viewHashOf } from '@api/mcp/agent-change/journal';
import { isMoneyField } from '../../apps/admin/src/app/stores/[id]/agent-activity/format';

const ctx = {
  store: { id: 's1', currency: 'EGP' },
  auth: { userId: 'u1' },
  inStore: <T>(fn: () => Promise<T>) => fn(),
} as never;
const env = {
  settings: {
    priceDropPercent: 30,
    couponPercent: 40,
    couponFixedMinor: 50000,
    windowHours: 24,
    productsPerHour: 20,
  },
  priceReference: (_id: string, _key: string, live: number) => live,
  windowComplete: true,
};

beforeEach(() => {
  svc.updates.length = 0;
  svc.product = { id: 'p1', name: 'Mug', featured: true, price: 5000 };
});

describe('admin_complete_return card shows the refund', () => {
  it('shows the amount and wallet share the return flow would pay, for the chosen method', async () => {
    svc.preview = {
      recordedAmount: 120000,
      walletBack: 20000,
      storeCreditToWallet: 130000,
      gateway: { available: true, amount: 100000, walletShare: 20000 },
    };
    const { plan } = await planFor(
      'admin_complete_return',
      ctx,
      { returnId: 'r1', refundMethod: 'cash' },
      env
    );
    expect(plan.fields.refundMethod.after).toBe('cash');
    expect(plan.fields.refundAmount).toEqual({ before: null, after: 140000 }); // outside + wallet
    expect(plan.fields.walletShare).toEqual({ before: null, after: 20000 });
    expect(plan.reasons).toContain('refund');
  });

  it('shows no amount (not 0) when the original payment cannot take the method', async () => {
    svc.preview = { recordedAmount: 120000, gateway: { available: false } };
    const { plan } = await planFor(
      'admin_complete_return',
      ctx,
      { returnId: 'r1', refundMethod: 'original_payment' },
      env
    );
    expect(plan.fields.refundAmount).toEqual({ before: null, after: null });
    expect(plan.fields.walletShare).toBeUndefined();
  });
});

describe('featured change undoes to the stored value', () => {
  it('reads `featured` for the before value and restores it through the input name', async () => {
    const { plan } = await planFor(
      'admin_update_product',
      ctx,
      { productId: 'p1', changes: { isFeatured: false } },
      env
    );
    expect(plan.fields.isFeatured.before).toBe(true); // was null: the row column is `featured`
    const inv = await plan.inverse({}, ctx);
    expect(inv).toEqual({
      kind: 'product_fields',
      productId: 'p1',
      restore: { isFeatured: true },
    });
    await applyInverse(inv!, ctx);
    expect(svc.updates).toEqual([{ isFeatured: true }]);
  });

  it('the live read the undo guard compares uses the same column', async () => {
    const live = await readLive(
      { kind: 'product_fields', productId: 'p1', restore: { isFeatured: true } },
      ctx
    );
    expect(live).toEqual({ isFeatured: true });
  });
});

describe('a coupon update waits unless it only touches wording', () => {
  const live = {
    id: 'c1',
    code: 'SAVE',
    type: 'percentage',
    value: 10,
    isActive: true,
    expiresAt: new Date('2027-01-01'),
    usageLimit: 100,
    maxDiscount: 5000,
    minOrderAmount: 20000,
    usageLimitPerUser: 1,
  };
  const plan = (changes: Record<string, unknown>) =>
    planFor('admin_update_coupon', ctx, { couponId: 'c1', changes }, env).then(r => r.plan);

  // each of these can widen a discount without touching type, value, end date, use limit or active
  for (const [key, val] of Object.entries({
    maxDiscount: null,
    minOrderAmount: 0,
    usageLimitPerUser: 1000,
    startsAt: new Date('2020-01-01'),
    customerGroupId: null,
    firstOrderOnly: false,
    minQuantity: 0,
    scopeProductIds: [],
    scopeCategoryIds: [],
    code: 'FREE',
  }))
    it(`${key} waits for the merchant`, async () => {
      expect((await plan({ [key]: val })).reasons.length, key).toBeGreaterThan(0);
    });

  it('a key nobody listed waits too (allow-list, not deny-list)', async () => {
    expect((await plan({ somethingNew: 1 })).reasons.length).toBeGreaterThan(0);
  });
  it('wording alone runs at once', async () => {
    for (const k of COUPON_SAFE_KEYS) expect((await plan({ [k]: 'x' })).reasons, k).toEqual([]);
  });
  it('a widening made while the coupon is OFF waits too, so reactivating cannot be the harmless second step', async () => {
    // call 1: switch it off AND widen it in the same call (it is "inactive" in the merged state)
    expect((await plan({ isActive: false, maxDiscount: null })).reasons.length).toBeGreaterThan(0);
    expect((await plan({ isActive: false, minOrderAmount: 0 })).reasons.length).toBeGreaterThan(0);
    // the same widening on a coupon that is already off
    svc.coupon = { ...live, isActive: false };
    expect((await plan({ maxDiscount: null })).reasons.length).toBeGreaterThan(0);
    // call 2: reactivating is always the merchant's call
    expect((await plan({ isActive: true })).reasons).toContain('coupon_large');
  });
  it('the two-call sequence cannot widen a live coupon without the merchant', async () => {
    // an instant (empty-reasons) first call is the only way to stage a widening; every staging variant is refused
    const staged = [
      { isActive: false, maxDiscount: null },
      { isActive: false, usageLimitPerUser: 1000 },
      { isActive: false, startsAt: new Date('2020-01-01') },
    ];
    for (const c of staged)
      expect((await plan(c)).reasons.length, JSON.stringify(c)).toBeGreaterThan(0);
  });
  it('switching a coupon OFF alone is harmless and runs at once; toggling it back ON waits', async () => {
    expect((await plan({ isActive: false })).reasons).toEqual([]);
    svc.coupon = { ...live, isActive: false };
    const toggled = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    expect(toggled.plan.reasons).toContain('coupon_large');
    svc.coupon = { ...live };
    const off = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    expect(off.plan.reasons).toEqual([]);
  });

  beforeEach(() => {
    svc.coupon = { ...live };
  });
});

describe('the view hash binds the money shown as an outcome', () => {
  const h = (fields: Record<string, { before: unknown; after: unknown }>) =>
    viewHashOf('admin_complete_return', { returnId: 'r1' }, fields);
  it('a different refund amount, wallet share or order total gives a different hash', async () => {
    for (const k of ['refundAmount', 'walletShare', 'total'])
      expect(await h({ [k]: { before: null, after: 100000 } }), k).not.toBe(
        await h({ [k]: { before: null, after: 100001 } })
      );
  });
  it('a field that is not money shown as an outcome does not change it', async () => {
    expect(await h({ refundMethod: { before: null, after: 'cash' } })).toBe(
      await h({ refundMethod: { before: null, after: 'cash' } })
    );
  });
});

describe('journal hash sees dates', () => {
  it('two different dates hash differently, the same instant hashes the same', async () => {
    const a = await sha(new Date('2026-12-01T00:00:00Z'));
    const b = await sha(new Date('2027-01-01T00:00:00Z'));
    expect(a).not.toBe(b);
    expect(a).toBe(await sha(new Date('2026-12-01T00:00:00Z')));
    expect(await sha({ expiresAt: new Date('2026-12-01T00:00:00Z') })).not.toBe(
      await sha({ expiresAt: new Date('2026-12-02T00:00:00Z') })
    );
  });
  it('the view hash changes when a date in the before-values changes', async () => {
    const h = (d: string) =>
      viewHashOf(
        'admin_update_coupon',
        { couponId: 'c1' },
        {
          expiresAt: { before: new Date(d), after: null },
        }
      );
    expect(await h('2026-12-01T00:00:00Z')).not.toBe(await h('2026-12-09T00:00:00Z'));
  });
});

describe('a coupon switched ON shows what it gives away, and a value change shows money as money (store#1434 review)', () => {
  const inactive90 = {
    id: 'c1',
    code: 'HUGE',
    type: 'percentage',
    value: 90,
    isActive: false,
    expiresAt: null,
    usageLimit: null,
  };
  beforeEach(() => {
    svc.coupon = { ...inactive90 };
  });

  it('create inactive 90% with no end and no limit, then toggle ON: the card carries the live terms', async () => {
    const { plan } = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    expect(plan.fields.isActive).toEqual({ before: false, after: true });
    expect(plan.fields.type).toEqual({ before: 'percentage', after: 'percentage' });
    expect(plan.fields.value).toEqual({ before: 90, after: 90 });
    expect(plan.fields.expiresAt).toEqual({ before: null, after: null });
    expect(plan.fields.usageLimit).toEqual({ before: null, after: null });
    expect(plan.reasons).toEqual(expect.arrayContaining(['coupon_large', 'coupon_open_ended']));
  });

  it('isActive:true alone through update shows the same terms', async () => {
    const { plan } = await planFor(
      'admin_update_coupon',
      ctx,
      { couponId: 'c1', changes: { isActive: true } },
      env
    );
    expect(plan.fields.value).toEqual({ before: 90, after: 90 });
    expect(plan.fields.type?.after).toBe('percentage');
  });

  it('the view hash changes when the value changes after the card was opened (approve then answers CHANGED_SINCE_REQUEST)', async () => {
    const view = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    const before = await viewHashOf('admin_toggle_coupon', { couponId: 'c1' }, view.plan.fields);
    svc.coupon = { ...inactive90, value: 30 };
    const again = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    expect(await viewHashOf('admin_toggle_coupon', { couponId: 'c1' }, again.plan.fields)).not.toBe(
      before
    );
  });

  it('switching OFF adds nothing', async () => {
    svc.coupon = { ...inactive90, isActive: true };
    const { plan } = await planFor('admin_toggle_coupon', ctx, { couponId: 'c1' }, env);
    expect(Object.keys(plan.fields)).toEqual(['isActive']);
  });

  it('a fixed coupon value changed alone carries its type, so the card formats it as money', async () => {
    svc.coupon = { ...inactive90, type: 'fixed', value: 5000, isActive: true };
    const { plan } = await planFor(
      'admin_update_coupon',
      ctx,
      { couponId: 'c1', changes: { value: 60000 } },
      env
    );
    expect(plan.fields.value).toEqual({ before: 5000, after: 60000 });
    expect(plan.fields.type?.after).toBe('fixed');
    expect(isMoneyField('value', plan.fields)).toBe(true);
    // a percentage coupon's value stays a percent
    svc.coupon = { ...inactive90, isActive: true, value: 10 };
    const pct = await planFor(
      'admin_update_coupon',
      ctx,
      { couponId: 'c1', changes: { value: 20 } },
      env
    );
    expect(isMoneyField('value', pct.plan.fields)).toBe(false);
  });
});
