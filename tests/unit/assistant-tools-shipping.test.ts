/** Shipping assistant tools (plan 4 C2): rates, checkout delivery, carrier switches. Checkout-visible = confirm; no secrets; foreign ids never reach `run`. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  ToolForbidden,
  effectivePolicy,
  type TurnCtx,
  type ToolSpec,
} from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  rates: [] as Array<Record<string, unknown>>,
  carriers: [] as Array<Record<string, unknown>>,
  featureEnabled: vi.fn(),
  insertAuditLog: vi.fn(),
  getAreaRatesByIds: vi.fn(),
  updateAreaRate: vi.fn(),
  storeUpdate: vi.fn(),
  upsertCarrierConfig: vi.fn(),
  getPublicCarrierConfigs: vi.fn(),
}));
vi.mock('../../apps/api/src/smart-layer/identity-reads', async () => {
  return {
    identityRows: async () =>
      m.rates.map(r => ({ ...r, area: `${r.area}${r.id === 'r1' ? '' : r.id}` })),
  };
});
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: m.insertAuditLog }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: async () => m.row } }),
}));
vi.mock('@api/services/store.service', () => ({ StoreService: { update: m.storeUpdate } }));
vi.mock('@api/services/shipping.service', () => ({
  ShippingService: { getAreaRatesByIds: m.getAreaRatesByIds, updateAreaRate: m.updateAreaRate },
  areaNeedsPrice: () => new Error('DELIVERY_FEE_REQUIRED'),
}));
vi.mock('@api/services/shipping-carrier.service', () => ({
  shippingCarrierService: {
    upsertCarrierConfig: m.upsertCarrierConfig,
    getPublicCarrierConfigs: m.getPublicCarrierConfigs,
    isCarrierOnNow: async (_s: string, c: string) =>
      m.carriers.some(x => x.carrier === c && x.enabled),
  },
}));
vi.mock('@api/services/carriers/carrier-connection.service', () => ({
  assertMayConfigureCarrier: vi.fn(),
}));

import { applyThenUndo } from './helpers/undo-roundtrip';
import { shippingTools } from '@api/smart-layer/tools/shipping.tools';

const ctx = (role = 'store_admin'): TurnCtx => ({
  product: 'store',
  storeId: 'S1',
  userId: 'u1',
  role,
  locale: 'ar',
  now: 1_800_000_000_000,
  conversationId: 'c1',
  releaseId: 'r',
});
const tool = (n: string): ToolSpec => shippingTools().find(t => t.name === n)!;
const parse = (n: string, a: unknown) => tool(n).args.parse(a) as never;
const R1 = {
  id: 'r1',
  governorate: 'Cairo',
  governorateAr: 'القاهرة',
  area: 'Nasr City',
  areaAr: 'مدينة نصر',
  deliveryFee: 5000,
  freeShippingThreshold: null,
  isActive: true,
  updatedAt: new Date('2026-11-01T00:00:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  m.featureEnabled.mockResolvedValue(true);
  m.insertAuditLog.mockResolvedValue(undefined);
  m.rates = [R1];
  m.getAreaRatesByIds.mockImplementation(async (_s: string, ids: string[]) =>
    m.rates.filter(r => ids.includes(r.id as string))
  );
  m.updateAreaRate.mockResolvedValue({ id: 'r1' });
  m.getPublicCarrierConfigs.mockImplementation(async () => m.carriers);
  m.carriers = [{ carrier: 'bosta', enabled: true, isDefault: false }];
  m.row = {
    settings: {
      minimumOrderFils: 10000,
      deliveryDays: { min: 1, max: 3 },
      checkoutDelivery: { windows: { enabled: true, items: [] }, daysAhead: 2 },
    },
  };
});

describe('shipping tools', () => {
  it('exposes the planned tools, none taking a store id or a secret', () => {
    const ts = shippingTools();
    expect(ts.map(t => t.name).sort()).toEqual(
      ['carrier_settings', 'checkout_delivery_set', 'shipping_rate_set'].sort()
    );
    for (const t of ts) {
      expect(t.undo).toBe('reversible');
      expect(JSON.stringify(t.jsonSchema)).not.toMatch(/store_?id|password|apiKey|secret|token/i);
    }
    expect(
      tool('carrier_settings').args.safeParse({ carrier: 'bosta', apiKey: 'k', enabled: true })
        .success
    ).toBe(false);
  });

  describe('shipping_rate_set', () => {
    const args = { rates: [{ rateId: 'r1', deliveryFeeEgp: 60.5, freeShippingOverEgp: 1000 }] };
    it('preview: before/after in EGP, etag, restore = before values, checkout + price flags', async () => {
      const d = await tool('shipping_rate_set').preview!(ctx(), parse('shipping_rate_set', args));
      expect(d.rows.map(r => [r.before, r.after])).toEqual([
        ['50', 60.5],
        [null, 1000],
      ]);
      expect(d.etag).toMatch(/^[0-9a-f]{32}$/);
      expect((d.payload as { restore: unknown }).restore).toEqual({
        rates: [{ rateId: 'r1', deliveryFeeEgp: 50, freeShippingOverEgp: null }],
      });
      expect(d.touchesCheckout).toBe(true);
      expect(d.changesPrice).toBe(true);
      expect(effectivePolicy(tool('shipping_rate_set'), d).reasons).toEqual(
        expect.arrayContaining(['checkout', 'price'])
      );
    });
    it('a 25-item change has affectedCount 25 and escalates as bulk', async () => {
      m.rates = Array.from({ length: 25 }, (_, i) => ({ ...R1, id: `r${i}` }));
      const a = { rates: m.rates.map(r => ({ rateId: r.id as string, isActive: false })) };
      const d = await tool('shipping_rate_set').preview!(ctx(), parse('shipping_rate_set', a));
      expect(d.affectedCount).toBe(25);
      expect(effectivePolicy(tool('shipping_rate_set'), d).reasons).toContain('bulk');
      expect(d.changesPrice).toBeUndefined();
    });
    it('apply goes through runAsMerchant as the assistant, fee converted to piasters', async () => {
      const t = tool('shipping_rate_set');
      const a = parse('shipping_rate_set', args);
      const r = await t.apply!(ctx(), a, await t.preview!(ctx(), a));
      expect(r.ok).toBe(true);
      expect(m.updateAreaRate).toHaveBeenCalledWith('S1', 'r1', {
        deliveryFee: 6050,
        freeShippingThreshold: 100000,
      });
      expect(m.insertAuditLog.mock.calls[0][0].details).toMatchObject({
        actor: 'assistant',
        phase: 'intent',
        tool: 'shipping_rate_set',
      });
    });
    it('staff gets ToolForbidden at apply and nothing runs', async () => {
      const t = tool('shipping_rate_set');
      const a = parse('shipping_rate_set', args);
      const d = await t.preview!(ctx(), a);
      await expect(t.apply!(ctx('staff'), a, d)).rejects.toBeInstanceOf(ToolForbidden);
      expect(m.updateAreaRate).not.toHaveBeenCalled();
    });
    it('the inverse restores the before values through the same tool', async () => {
      const t = tool('shipping_rate_set');
      const a = parse('shipping_rate_set', args);
      const d = await t.preview!(ctx(), a);
      const inv = t.inverse!(ctx(), a, d, { ok: true, etagAfter: 'x' });
      expect(inv).toEqual({
        tool: 'shipping_rate_set',
        args: { rates: [{ rateId: 'r1', deliveryFeeEgp: 50, freeShippingOverEgp: null }] },
      });
      expect(() => t.args.parse(inv!.args)).not.toThrow();
    });
    it('a foreign id never reaches run', async () => {
      const t = tool('shipping_rate_set');
      const a = parse('shipping_rate_set', { rates: [{ rateId: 'foreign', isActive: false }] });
      await expect(t.preview!(ctx(), a)).rejects.toThrow(/not found/);
      await expect(t.apply!(ctx(), a, {} as never)).rejects.toThrow(/not found/);
      expect(m.updateAreaRate).not.toHaveBeenCalled();
    });
    it('a hand edit changes the etag; an empty change or duplicate area is refused', async () => {
      const t = tool('shipping_rate_set');
      const a = parse('shipping_rate_set', args);
      const e1 = (await t.preview!(ctx(), a)).etag;
      m.rates = [{ ...R1, deliveryFee: 7000 }];
      expect((await t.preview!(ctx(), a)).etag).not.toBe(e1);
      expect(t.args.safeParse({ rates: [{ rateId: 'r1' }] }).success).toBe(false);
      expect(
        t.args.safeParse({
          rates: [
            { rateId: 'r1', isActive: true },
            { rateId: 'r1', isActive: false },
          ],
        }).success
      ).toBe(false);
    });
    it('"free over" is above 0 or null: 0 and less never become free delivery', async () => {
      const t = tool('shipping_rate_set');
      const ok = (v: unknown) =>
        t.args.safeParse({ rates: [{ rateId: 'r1', freeShippingOverEgp: v }] }).success;
      expect(['-500', -500, '0', 0].map(ok)).toEqual([false, false, false, false]);
      expect([null, '500'].map(ok)).toEqual([true, true]);
      // a 0 the old settings form stored is no amount, so undo writes none instead of a 0 that is refused
      m.rates = [{ ...R1, freeShippingThreshold: 0 }];
      const a = parse('shipping_rate_set', args);
      const d = await t.preview!(ctx(), a);
      expect(d.rows[1]!.before).toBeNull();
      const inv = t.inverse!(ctx(), a, d, { ok: true, etagAfter: 'x' });
      expect(inv!.args).toMatchObject({ rates: [{ freeShippingOverEgp: null }] });
    });
    it('an area without a price is not switched on as free; a free area that was switched off comes back free', async () => {
      const t = tool('shipping_rate_set');
      const set = (isActive: boolean, more = {}) =>
        parse('shipping_rate_set', { rates: [{ rateId: 'r1', isActive, ...more }] });
      m.rates = [{ ...R1, deliveryFee: 0, isActive: false }];
      await expect(t.preview!(ctx(), set(true))).rejects.toThrow('DELIVERY_FEE_REQUIRED');
      await expect(t.preview!(ctx(), set(true, { deliveryFeeEgp: 0 }))).resolves.toBeTruthy();
      m.rates = [{ ...R1, deliveryFee: 0, isActive: true }];
      const d = await t.preview!(ctx(), set(false));
      const undo = t.inverse!(ctx(), set(false), d, { ok: true, etagAfter: 'x' })!.args;
      expect(undo).toEqual({ rates: [{ rateId: 'r1', isActive: true, deliveryFeeEgp: 0 }] });
      m.rates = [{ ...R1, deliveryFee: 0, isActive: false }];
      await expect(t.preview!(ctx(), t.args.parse(undo) as never)).resolves.toBeTruthy();
    });
  });

  describe('checkout_delivery_set', () => {
    const args = { minimumOrderEgp: 250.5, daysAhead: 5, deliveryOffDays: [5, 6] };
    it('preview shows before/after, restore is the before values, touches checkout', async () => {
      const t = tool('checkout_delivery_set');
      const d = await t.preview!(ctx(), parse('checkout_delivery_set', args));
      expect(d.rows.map(r => [r.before, r.after])).toEqual([
        [100, 250.5],
        [null, [5, 6]],
        [2, 5],
      ]);
      expect((d.payload as { restore: unknown }).restore).toEqual({
        minimumOrderEgp: 100,
        deliveryOffDays: null,
        daysAhead: 2,
      });
      expect(d.etag).toMatch(/^[0-9a-f]{32}$/);
      expect(effectivePolicy(t, d).reasons).toContain('checkout');
    });
    it('apply writes the route keys in piasters and keeps the merchant windows', async () => {
      const t = tool('checkout_delivery_set');
      const a = parse('checkout_delivery_set', args);
      await t.apply!(ctx(), a, await t.preview!(ctx(), a));
      expect(m.storeUpdate).toHaveBeenCalledWith('S1', {
        settings: {
          minimumOrderFils: 25050,
          deliveryOffDays: [5, 6],
          checkoutDelivery: { windows: { enabled: true, items: [] }, daysAhead: 5 },
        },
      });
      expect(m.insertAuditLog.mock.calls[0][0].details).toMatchObject({ actor: 'assistant' });
    });
    it('staff is forbidden; the inverse is the same tool with the before values; bad input refused', async () => {
      const t = tool('checkout_delivery_set');
      const a = parse('checkout_delivery_set', args);
      const d = await t.preview!(ctx(), a);
      await expect(t.apply!(ctx('staff'), a, d)).rejects.toBeInstanceOf(ToolForbidden);
      expect(m.storeUpdate).not.toHaveBeenCalled();
      const inv = t.inverse!(ctx(), a, d, { ok: true, etagAfter: 'x' });
      expect(inv!.tool).toBe('checkout_delivery_set');
      expect(() => t.args.parse(inv!.args)).not.toThrow();
      expect(t.args.safeParse({ daysAhead: 99 }).success).toBe(false);
      expect(t.args.safeParse({ deliveryDays: { min: 5, max: 1 } }).success).toBe(false);
      expect(t.args.safeParse({}).success).toBe(false);
    });
  });

  describe('carrier_settings', () => {
    const args = { carrier: 'bosta', enabled: false };
    it('preview, apply via the carrier service, plan gate, inverse; never a credential', async () => {
      const t = tool('carrier_settings');
      const a = parse('carrier_settings', args);
      const d = await t.preview!(ctx(), a);
      expect(d.rows[0]).toMatchObject({ before: true, after: false });
      expect((d.payload as { restore: unknown }).restore).toEqual({
        carrier: 'bosta',
        enabled: true,
      });
      await t.apply!(ctx(), a, d);
      expect(m.upsertCarrierConfig).toHaveBeenCalledWith('S1', 'bosta', { enabled: false });
      expect(m.insertAuditLog.mock.calls[0][0].details).toMatchObject({ actor: 'assistant' });
      const inv = t.inverse!(ctx(), a, d, { ok: true, etagAfter: 'x' });
      expect(inv).toBeNull(); // turning a connected carrier back on is the activation screen's job: no undo for the "off"
      expect(JSON.stringify(d)).not.toMatch(/credential/i);
    });
    describe('turning a connected carrier ON is never the assistant (the confirm step is the activation screen)', () => {
      const off = (carrier: string) => {
        m.carriers = [{ carrier, enabled: false, isDefault: false }];
        m.upsertCarrierConfig.mockImplementation(async (_s: string, c: string, i: any) => {
          const r = m.carriers.find(x => x.carrier === c);
          if (r && i.enabled !== undefined) r.enabled = i.enabled;
          return {};
        });
      };
      it('refuses enabled:true for a carrier that is off, at preview AND at apply, with a plain bilingual sentence', async () => {
        off('bosta');
        const t = tool('carrier_settings');
        const a = parse('carrier_settings', { carrier: 'bosta', enabled: true });
        const err = await t.preview!(ctx(), a).catch((e: any) => e);
        expect(err).toMatchObject({ statusCode: 409, code: 'CONFIRMATION_REQUIRED' });
        expect(err.message).toMatch(/شاشة شركات الشحن/);
        expect(err.message).toMatch(/shipping-companies screen/);
        // a forged / stored card that skips the preview still cannot write
        const forged = { payload: { args: a, restore: null }, etag: 'x' } as never;
        await expect(t.apply!(ctx(), a, forged)).rejects.toMatchObject({
          code: 'CONFIRMATION_REQUIRED',
        });
        expect(m.upsertCarrierConfig).not.toHaveBeenCalled();
      });
      it('the "off" of a connected carrier has no undo and says where to turn it on; the carrier stays off', async () => {
        m.carriers = [{ carrier: 'bosta', enabled: true, isDefault: false }];
        off('bosta');
        m.carriers[0].enabled = true;
        const t = tool('carrier_settings');
        const a = parse('carrier_settings', { carrier: 'bosta', enabled: false });
        const draft = await t.preview!(ctx(), a);
        expect(draft.summary.ar).toMatch(/شاشة شركات الشحن/);
        expect(draft.summary.en).toMatch(/shipping-companies screen/);
        expect(t.inverse!(ctx(), a, draft, {} as never)).toBeNull();
        const r = await applyThenUndo(shippingTools(), t, { carrier: 'bosta', enabled: false });
        expect(r.undo).toBe('irreversible');
        expect(m.carriers[0].enabled).toBe(false);
        expect(m.upsertCarrierConfig).toHaveBeenCalledTimes(1); // only the "off"
      });
      it('manual delivery on, a carrier already on (settings save) and turning off still work', async () => {
        const t = tool('carrier_settings');
        off('manual');
        const man = parse('carrier_settings', { carrier: 'manual', enabled: true });
        await t.apply!(ctx(), man, await t.preview!(ctx(), man));
        expect(m.upsertCarrierConfig).toHaveBeenCalledWith('S1', 'manual', { enabled: true });
        m.carriers = [{ carrier: 'bosta', enabled: true, isDefault: false }];
        const same = parse('carrier_settings', { carrier: 'bosta', enabled: true });
        await t.apply!(ctx(), same, await t.preview!(ctx(), same));
        expect(m.upsertCarrierConfig).toHaveBeenCalledWith('S1', 'bosta', { enabled: true });
      });
      it('the tool and its field no longer offer to turn a connected company on', () => {
        const t = tool('carrier_settings');
        expect(t.description).not.toMatch(/Turn an already connected/);
        expect(t.description).toMatch(/never turns a connected company/);
        expect(JSON.stringify(t.jsonSchema)).toMatch(/never here/);
      });
    });
    it('staff is forbidden and a plan without shipping_carriers is refused', async () => {
      const t = tool('carrier_settings');
      const a = parse('carrier_settings', args);
      const d = await t.preview!(ctx(), a);
      await expect(t.apply!(ctx('staff'), a, d)).rejects.toBeInstanceOf(ToolForbidden);
      m.featureEnabled.mockResolvedValue(false);
      await expect(t.preview!(ctx(), a)).rejects.toThrow();
      expect(m.upsertCarrierConfig).not.toHaveBeenCalled();
    });
  });
});

describe('role and plan gates on every tool (mutation targets: roles gate, feature gate)', () => {
  const cases: Array<{ name: string; args: unknown; feature?: boolean }> = [
    { name: 'shipping_rate_set', args: { rates: [{ rateId: 'r1', deliveryFeeEgp: 60 }] } },
    { name: 'checkout_delivery_set', args: { minimumOrderEgp: 250 } },
    // the default switch round-trips; the undo of an "off" of a connected carrier is refused on purpose (see the carrier_settings tests above)
    { name: 'carrier_settings', args: { carrier: 'bosta', isDefault: true }, feature: true },
  ];
  for (const c of cases) {
    it(`${c.name}: staff is refused at preview, the card is never built`, async () => {
      await expect(tool(c.name).preview!(ctx('staff'), parse(c.name, c.args))).rejects.toThrow(
        /FORBIDDEN/
      );
    });
    it(`${c.name}: staff is refused at apply and nothing is written`, async () => {
      const t = tool(c.name);
      const a = parse(c.name, c.args);
      const d = await t.preview!(ctx(), a);
      await expect(t.apply!(ctx('staff'), a, d)).rejects.toBeInstanceOf(ToolForbidden);
      expect(m.insertAuditLog).not.toHaveBeenCalled();
    });
    it(`${c.name}: a super admin never acts through it`, async () => {
      await expect(
        tool(c.name).preview!(ctx('super_admin'), parse(c.name, c.args))
      ).rejects.toThrow(/FORBIDDEN/);
    });
    if (c.feature) {
      it(`${c.name}: plan feature off is refused at preview and at apply`, async () => {
        const t = tool(c.name);
        const a = parse(c.name, c.args);
        const d = await t.preview!(ctx(), a);
        m.featureEnabled.mockResolvedValue(false);
        await expect(t.preview!(ctx(), a)).rejects.toThrow(/FORBIDDEN/);
        await expect(t.apply!(ctx(), a, d)).rejects.toBeInstanceOf(ToolForbidden);
      });
    }
    it(`${c.name}: undo through the engine round trip is accepted and its args pass validation`, async () => {
      const t = tool(c.name);
      const r = await applyThenUndo(shippingTools(), t, c.args);
      expect(r.applied).toBe('applied');
      expect(['undone', 'needs_confirm']).toContain(r.undo);
      const a = parse(c.name, c.args);
      const d = await t.preview!(ctx(), a);
      const inv = t.inverse!(ctx(), a, d, { ok: true, etagAfter: 'x' });
      if (inv) expect(() => t.args.parse(inv.args)).not.toThrow();
    });
  }
});
