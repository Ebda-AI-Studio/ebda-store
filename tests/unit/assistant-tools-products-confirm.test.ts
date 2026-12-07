/** Store assistant confirm-class product tools (plan 4 C2): delete one product, bulk update up to 200. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolForbidden, effectivePolicy, type TurnCtx } from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(),
  insertAuditLog: vi.fn(),
  auditLog: vi.fn(),
  getById: vi.fn(),
  del: vi.fn(),
  bulkUpdate: vi.fn(),
  getCategories: vi.fn(),
  list: vi.fn(),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: m.insertAuditLog }));
vi.mock('@api/middleware/security', () => ({ auditLog: m.auditLog }));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/services/product.service', () => ({
  ProductService: {
    getById: m.getById,
    delete: m.del,
    bulkUpdate: m.bulkUpdate,
    getCategories: m.getCategories,
    list: m.list,
  },
}));

import { applyThenUndo } from './helpers/undo-roundtrip';
import { productsConfirmTools } from '@api/smart-layer/tools/products-confirm.tools';

const S = '11111111-1111-4111-8111-111111111111';
const ctx = (role = 'store_admin'): TurnCtx => ({
  product: 'store',
  storeId: S,
  userId: 'u1',
  role,
  locale: 'ar',
  now: 1_800_000_000_000,
  conversationId: 'c1',
  releaseId: 'r',
});
const tool = (name: string) => productsConfirmTools().find(x => x.name === name)!;
const parse = (name: string, a: unknown) => tool(name).args.parse(a) as never;
const auditActor = () => m.insertAuditLog.mock.calls.at(-1)![0].details.actor;

const prod = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Abaya ${id}`,
  price: 10000,
  status: 'active',
  featured: false,
  isNew: false,
  isBestSeller: false,
  inventory: 5,
  totalInventory: 5,
  variantCount: 0,
  pricingMode: null,
  ...over,
});
const DB: Record<string, ReturnType<typeof prod>> = {};
beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(DB)) delete DB[k];
  for (let i = 1; i <= 30; i++) DB[`p${i}`] = prod(`p${i}`);
  m.featureEnabled.mockResolvedValue(true);
  m.insertAuditLog.mockResolvedValue(undefined);
  m.auditLog.mockResolvedValue(undefined);
  m.getById.mockImplementation(async (_s: string, id: string) => {
    if (!DB[id]) throw new Error('NOT_FOUND: product not in this store');
    return DB[id];
  });
  m.del.mockResolvedValue(undefined);
  m.bulkUpdate.mockImplementation(async (_s: string, ids: string[]) => ({
    updated: ids.length,
    skippedVariantProducts: 0,
  }));
  m.getCategories.mockResolvedValue([
    { id: 'virtual:best-sellers', name: 'Best Sellers', nameAr: 'x' },
    { id: 'c1', name: 'Abayas', nameAr: 'عبايات' },
  ]);
  m.list.mockImplementation(async () => ({
    products: Object.values(DB),
    meta: { total: Object.keys(DB).length },
  }));
});

describe('product_delete', () => {
  const t = () => tool('product_delete');
  it('is confirm-class, flags deletes, has no inverse, and effectivePolicy reports delete + irreversible', async () => {
    expect([t().policy, t().deletes, t().undo, t().inverse]).toEqual([
      'confirm',
      true,
      'irreversible',
      undefined,
    ]);
    const d = await t().preview!(ctx(), parse('product_delete', { productId: 'p1' }));
    const e = effectivePolicy(t(), d);
    expect(e.policy).toBe('confirm');
    expect(e.reasons).toEqual(expect.arrayContaining(['delete', 'irreversible']));
  });
  it('the card shows name, price in EGP and stock read from the store', async () => {
    const d = await t().preview!(ctx(), parse('product_delete', { productId: 'p1' }));
    expect(d.etag).toMatch(/^[0-9a-f]{32}$/);
    expect(d.affectedCount).toBe(1);
    expect(d.rows.map(r => r.before)).toEqual(expect.arrayContaining(['Abaya p1', '100', 5]));
  });
  it('applies through runAsMerchant as the assistant with products:delete; staff is refused', async () => {
    const args = parse('product_delete', { productId: 'p1' });
    const draft = await t().preview!(ctx(), args);
    await t().apply!(ctx(), args, draft);
    expect(m.del).toHaveBeenCalledWith(S, 'p1');
    expect(auditActor()).toBe('assistant');
    expect(m.insertAuditLog.mock.calls[0]![0]).toMatchObject({
      action: 'product.deleted',
      resourceId: 'p1',
    });
    m.del.mockClear();
    await expect(t().apply!(ctx('staff'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    await expect(t().preview!(ctx('staff'), args)).rejects.toThrow();
    expect(m.del).not.toHaveBeenCalled();
  });
  it('a foreign product never reaches run', async () => {
    expect(t().refs!(parse('product_delete', { productId: 'x' }))).toEqual([
      { kind: 'product', id: 'x' },
    ]);
    await expect(
      t().preview!(ctx(), parse('product_delete', { productId: 'foreign' }))
    ).rejects.toThrow(/NOT_FOUND/);
    expect(m.del).not.toHaveBeenCalled();
  });
});

describe('products_bulk_update', () => {
  const t = () => tool('products_bulk_update');
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

  it('is confirm-class and compensating; a 10% change shows count, sample before/after and changesPrice', async () => {
    expect([t().policy, t().undo]).toEqual(['confirm', 'compensating']);
    const d = await t().preview!(
      ctx(),
      parse('products_bulk_update', { productIds: ids(3), pricePercent: -10 })
    );
    expect(d.changesPrice).toBe(true);
    expect(d.affectedCount).toBe(3);
    expect(d.rows[0]).toMatchObject({ before: 3, after: 3 });
    expect(d.rows.some(r => r.before === '100' && r.after === '90')).toBe(true);
    expect(effectivePolicy(t(), d).reasons).toEqual(expect.arrayContaining(['declared', 'price']));
  });
  it('a 25-product change has affectedCount 25 and escalates as bulk', async () => {
    const d = await t().preview!(
      ctx(),
      parse('products_bulk_update', { productIds: ids(25), status: 'draft' })
    );
    expect(d.affectedCount).toBe(25);
    expect(effectivePolicy(t(), d).reasons).toContain('bulk');
  });
  it('a category name resolves in the store; apply calls ProductService.bulkUpdate as the assistant', async () => {
    const args = parse('products_bulk_update', { categoryName: 'عبايات', pricePercent: -10 });
    const draft = await t().preview!(ctx(), args);
    expect(draft.affectedCount).toBe(30);
    await t().apply!(ctx(), args, draft);
    expect(m.list).toHaveBeenCalledWith(S, expect.objectContaining({ category: 'c1' }));
    expect(m.bulkUpdate).toHaveBeenCalledWith(S, ids(30).sort(), {
      price: { mode: 'adjustPct', value: -10 },
    });
    expect(auditActor()).toBe('assistant');
    expect(m.insertAuditLog.mock.calls[0]![0].action).toBe('product.bulk_update');
  });
  it('an unknown category, more than 200 products, or a store with none are refused before run', async () => {
    await expect(
      t().preview!(ctx(), parse('products_bulk_update', { categoryName: 'nope', status: 'draft' }))
    ).rejects.toThrow(/CATEGORY_NOT_FOUND/);
    m.list.mockResolvedValue({ products: [], meta: { total: 201 } });
    await expect(
      t().preview!(
        ctx(),
        parse('products_bulk_update', { categoryName: 'Abayas', status: 'draft' })
      )
    ).rejects.toThrow(/TOO_MANY/);
    expect(() =>
      t().args.parse({
        productIds: Array.from({ length: 201 }, (_, i) => `x${i}`),
        status: 'draft',
      })
    ).toThrow();
    expect(m.bulkUpdate).not.toHaveBeenCalled();
  });
  it('variant and gold-rate products keep their price and are counted as skipped', async () => {
    DB.p2 = prod('p2', { variantCount: 2 });
    DB.p3 = prod('p3', { pricingMode: 'gold_rate' });
    const d = await t().preview!(
      ctx(),
      parse('products_bulk_update', { productIds: ['p1', 'p2', 'p3'], pricePercent: 10 })
    );
    expect(d.affectedCount).toBe(1);
    expect(d.rows[1]).toMatchObject({ before: 2, after: 2 });
  });
  it('the inverse restores the before prices through the same tool and reads the same state (not stale)', async () => {
    DB.p2 = prod('p2', { price: 12345 });
    const args = parse('products_bulk_update', { productIds: ['p1', 'p2'], pricePercent: -10 });
    const draft = await t().preview!(ctx(), args);
    const inv = t().inverse!(ctx(), args, draft, { ok: true, etagAfter: 'x', result: {} })!;
    expect(inv.tool).toBe('products_bulk_update');
    expect(inv.args).toEqual({
      exact: [
        { productId: 'p1', price: 100 },
        { productId: 'p2', price: 123.45 },
      ],
    });
    const invArgs = parse('products_bulk_update', inv.args);
    expect((await t().preview!(ctx(), invArgs)).etag).toBe(draft.etag);
  });
  it('applying the inverse sets each distinct price back with bulkUpdate set (only products that differ)', async () => {
    DB.p1 = prod('p1', { price: 9000 }); // already discounted
    DB.p2 = prod('p2', { price: 9000 });
    const args = parse('products_bulk_update', {
      exact: [
        { productId: 'p1', price: 100 },
        { productId: 'p2', price: 90 },
      ],
    });
    const draft = await t().preview!(ctx(), args);
    expect(draft.affectedCount).toBe(1);
    await t().apply!(ctx(), args, draft);
    expect(m.bulkUpdate).toHaveBeenCalledTimes(1);
    expect(m.bulkUpdate).toHaveBeenCalledWith(S, ['p1'], { price: { mode: 'set', value: 10000 } });
  });
  it('store_admin only; a foreign product never reaches run; empty or mixed args are refused', async () => {
    const args = parse('products_bulk_update', { productIds: ['p1'], status: 'draft' });
    const draft = await t().preview!(ctx(), args);
    await expect(t().apply!(ctx('staff'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    await expect(
      t().preview!(
        ctx(),
        parse('products_bulk_update', { productIds: ['foreign'], status: 'draft' })
      )
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(
      t().preview!(ctx(), parse('products_bulk_update', { productIds: ['p1'] }))
    ).rejects.toThrow();
    await expect(
      t().preview!(
        ctx(),
        parse('products_bulk_update', { productIds: ['p1'], categoryName: 'x', status: 'draft' })
      )
    ).rejects.toThrow();
    expect(m.bulkUpdate).not.toHaveBeenCalled();
  });
  it('no argument is a store id; pricePercent is bounded', () => {
    expect(JSON.stringify(t().jsonSchema)).not.toMatch(/store_?id/i);
    expect(() => t().args.parse({ productIds: ['p1'], pricePercent: -95 })).toThrow();
  });
});

// ---- every tool: role + plan gates at preview and at apply; engine-level undo ------------------------------------------------------------------
const writes = () => [m.del, m.bulkUpdate];
const CASES: Array<[string, Record<string, unknown>, string[], string | null]> = [
  ['product_delete', { productId: 'p1' }, ['customer', 'staff'], null],
  [
    'products_bulk_update',
    { productIds: ['p1'], status: 'draft' },
    ['customer', 'staff'],
    'bulk_operations',
  ],
];
describe.each(CASES)('%s gates', (name, args, denied, feature) => {
  const t = () => tool(name);
  it.each(denied)('%s is refused at PREVIEW (no card is built)', async role => {
    await expect(t().preview!(ctx(role), parse(name, args))).rejects.toThrow(/FORBIDDEN/);
  });
  it.each(denied)(
    '%s is refused at APPLY with ToolForbidden and nothing is written',
    async role => {
      const a = parse(name, args);
      const draft = await t().preview!(ctx(), a);
      await expect(t().apply!(ctx(role), a, draft)).rejects.toBeInstanceOf(ToolForbidden);
      for (const fn of writes()) expect(fn).not.toHaveBeenCalled();
      expect(m.insertAuditLog).not.toHaveBeenCalled();
    }
  );
  it('a platform super admin never acts through it', async () => {
    await expect(t().preview!(ctx('super_admin'), parse(name, args))).rejects.toThrow(/FORBIDDEN/);
  });
  if (feature)
    it(`a plan without ${feature} is refused at preview and at apply`, async () => {
      const a = parse(name, args);
      const draft = await t().preview!(ctx(), a);
      m.featureEnabled.mockResolvedValue(false);
      await expect(t().preview!(ctx(), a)).rejects.toThrow(/feature/);
      await expect(t().apply!(ctx(), a, draft)).rejects.toBeInstanceOf(ToolForbidden);
      for (const fn of writes()) expect(fn).not.toHaveBeenCalled();
      expect(m.featureEnabled).toHaveBeenCalledWith(S, feature);
    });
});
describe('a confirm writes exactly what the card showed (no list is cut)', () => {
  const t = () => tool('products_bulk_update');
  const PRICE = 'Price (EGP) · ';
  const productRows = (rows: Array<{ label: { en: string }; after: unknown }>) =>
    rows.filter(r => r.label.en.startsWith(PRICE));

  it('a different price per product: EVERY product and EVERY price is on the card, the 1 EGP one included', async () => {
    const exact = Array.from({ length: 12 }, (_, i) => ({
      productId: `p${i + 1}`,
      price: i === 11 ? '1' : String(200 + i),
    }));
    const args = parse('products_bulk_update', { exact });
    const d = await t().preview!(ctx(), args);
    const shown = new Map(productRows(d.rows).map(r => [r.label.en.slice(PRICE.length), r.after]));
    expect(shown.size).toBe(12);
    for (const e of exact) expect(shown.get(`Abaya ${e.productId}`), e.productId).toBe(e.price);
    expect(d.affectedCount).toBe(12);
    expect(d.rows.some(r => r.label.en === 'More products change the same way')).toBe(false);
    // and what apply writes is exactly that set
    await t().apply!(ctx(), args, d);
    const written = m.bulkUpdate.mock.calls.flatMap(c => c[1] as string[]).sort();
    expect(written).toEqual(exact.map(e => e.productId).sort());
  });

  it('50 different prices (the most a call can carry) are all on the card', async () => {
    for (let i = 31; i <= 50; i++) DB[`p${i}`] = prod(`p${i}`);
    const exact = Array.from({ length: 50 }, (_, i) => ({
      productId: `p${i + 1}`,
      price: String(120 + i),
    }));
    const d = await t().preview!(ctx(), parse('products_bulk_update', { exact }));
    expect(productRows(d.rows)).toHaveLength(50);
    expect(
      productRows(d.rows)
        .map(r => r.after)
        .sort()
    ).toEqual(exact.map(e => e.price).sort());
  });

  it('more than 50 per-product values never reach the tool: the engine refuses the call before a card is made', async () => {
    const { validateCall } = await import('@ebda/shared/smart-layer');
    const exact = Array.from({ length: 51 }, (_, i) => ({ productId: `p${i + 1}`, price: '150' }));
    const v = await validateCall({ checkRefs: async () => ({ missing: [] }) }, ctx(), t(), {
      exact,
    });
    expect(v).toMatchObject({ ok: false, error: 'invalid_args' });
    expect((v as { detail: string }).detail).toMatch(/too many references/);
  });

  it('one rule over many products: the card shows the rule, the exact count, the lowest and highest new price and every row', async () => {
    DB.p2 = prod('p2', { price: 25000 });
    DB.p3 = prod('p3', { price: 5000 });
    const args = parse('products_bulk_update', { categoryName: 'عبايات', pricePercent: -10 });
    const d = await t().preview!(ctx(), args);
    const by = (en: string) => d.rows.find(r => r.label.en === en)!;
    expect(by('Products that change')).toMatchObject({ before: 30, after: 30 });
    expect(by('Price change').after).toBe('-10%');
    expect(by('Lowest price after the change (EGP)').after).toBe('45');
    expect(by('Highest price after the change (EGP)').after).toBe('225');
    expect(productRows(d.rows)).toHaveLength(30);
    expect(d.rows.some(r => r.label.en === 'More products change the same way')).toBe(false);
  });

  it('the set is frozen into the card: a product that joins the category later makes the approval stale', async () => {
    const args = parse('products_bulk_update', { categoryName: 'عبايات', pricePercent: -10 });
    const before = await t().preview!(ctx(), args);
    DB.p31 = prod('p31');
    const after = await t().preview!(ctx(), args);
    expect(after.etag).not.toBe(before.etag);
    expect(after.affectedCount).toBe(31);
  });

  it('flags only: one row per product that changes, and the count equals the rows', async () => {
    const productIds = Array.from({ length: 25 }, (_, i) => `p${i + 1}`);
    const d = await t().preview!(
      ctx(),
      parse('products_bulk_update', { productIds, status: 'draft' })
    );
    expect(d.rows.filter(r => r.label.en.startsWith('Status · '))).toHaveLength(25);
  });
});

describe('the one place that refuses a card that hides a write (kit)', () => {
  it('assertCardShowsEveryWrite throws when the shown count differs from the written count, and passes when equal', async () => {
    const { assertCardShowsEveryWrite } = await import('@api/smart-layer/tools/kit');
    expect(() => assertCardShowsEveryWrite('x', { items: { shown: 10, written: 12 } })).toThrow(
      /CARD_HIDES_VALUES/
    );
    expect(() =>
      assertCardShowsEveryWrite('x', { items: { shown: 12, written: 12 } })
    ).not.toThrow();
    expect(() => assertCardShowsEveryWrite('x', {})).not.toThrow();
  });

  it('a tool that cuts its list is refused at PREVIEW, so no card (and no approval) exists for it', async () => {
    const { change, shape, f, row, pair } = await import('@api/smart-layer/tools/kit');
    const cutting = change<{ ids?: string[] }>({
      name: 'products_bulk_update', // a name whose gate this file already satisfies
      capabilityId: 'product.bulk-update',
      description: 'cuts its list',
      schema: shape<{ ids?: string[] }>({ ids: f.list(f.id(), { max: 50 }) }, []),
      policy: 'confirm',
      undo: 'irreversible',
      gate: { roles: ['store_admin'], feature: 'bulk_operations' },
      audit: { action: 'x', resourceType: 'store' },
      state: async () => null,
      describe: (_c, a) => {
        const ids = a.ids ?? [];
        const shownRows = ids.slice(0, 10).map(id => row(id, id, null, 1));
        return {
          summary: pair('x', 'x'),
          rows: shownRows,
          affectedCount: ids.length,
          items: { shown: shownRows.length, written: ids.length },
        };
      },
      run: async () => ({}),
    });
    const ids = Array.from({ length: 12 }, (_, i) => `q${i}`);
    await expect(cutting.preview!(ctx(), { ids } as never)).rejects.toThrow(/CARD_HIDES_VALUES/);
    await expect(cutting.preview!(ctx(), { ids: ids.slice(0, 10) } as never)).resolves.toBeTruthy();
  });

  it('every tool whose card covers many items declares shown and written, or is listed here with the reason it is a count-and-rule card', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(__dirname, '../../apps/api/src/smart-layer/tools');
    // the many-item cards that show a rule and a count by design, or list every item on their own
    const RULE_CARDS: Record<string, string> = {
      'customers.tools.ts': 'a customer group: the rule and the member count',
      'marketing.tools.ts': 'recommendations: the id lists are the two rows; others are 0/1',
      'marketing-confirm.tools.ts': '0 or 1',
      'finance-suggest.tools.ts': '0 or 1',
      'messaging.tools.ts': 'a broadcast: the audience is a count; points award declares items',
      'notifications.tools.ts': 'one block of rows per event, all listed',
      'ops-people.tools.ts': 'gold rates: one row per karat, all listed',
      'shipping.tools.ts': 'one block of rows per area, all listed',
      'storefront.tools.ts': 'redirects all listed; AI jobs are a count',
    };
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter(x => x.endsWith('.tools.ts'))) {
      const src = readFileSync(join(dir, file), 'utf8');
      const many = [...src.matchAll(/affectedCount:\s*([^,\n]+)/g)]
        .map(x => x[1]!.trim())
        .filter(x => !/^(\d+|[a-z.]+ \? \d : \d)$/.test(x));
      if (many.length && !/\bitems:\s*\{\s*shown/.test(src) && !RULE_CARDS[file])
        offenders.push(`${file}: ${many.join(' | ')}`);
      // a card list cut to a sample is never allowed
      expect(/^\s*rows\s*:[^\n]*\.slice\(0,/m.test(src), `${file} cuts a card list`).toBe(false);
      expect(
        /touched\.slice\(0,|\ball\s*\.slice\(0,\s*\d+\)\s*\.map/.test(src),
        `${file} samples items`
      ).toBe(false);
    }
    expect(offenders).toEqual([]);
  });
});

describe('engine-level journal', () => {
  it('product_delete: confirm then apply, and undo says irreversible (no inverse)', async () => {
    const r = await applyThenUndo(
      productsConfirmTools(),
      tool('product_delete'),
      parse('product_delete', { productId: 'p1' })
    );
    expect(r).toMatchObject({ applied: 'applied', undo: 'irreversible' });
    expect(m.del).toHaveBeenCalledWith(S, 'p1');
  });
  it('products_bulk_update: confirm then apply; undo restores the before prices and its args pass validation', async () => {
    const t = tool('products_bulk_update');
    const a = parse('products_bulk_update', {
      productIds: ['p1', 'p2'],
      pricePercent: -10,
      status: 'draft',
    });
    const draft = await t.preview!(ctx(), a);
    const inv = t.inverse!(ctx(), a, draft, { ok: true, etagAfter: 'x' })!;
    expect(t.args.safeParse(inv.args).success).toBe(true);
    const r = await applyThenUndo(productsConfirmTools(), t, a);
    expect(r).toMatchObject({ applied: 'applied' });
    expect(['undone', 'needs_confirm']).toContain(r.undo);
    expect(m.bulkUpdate).toHaveBeenCalledWith(S, ['p1', 'p2'], {
      status: 'draft',
      price: { mode: 'adjustPct', value: -10 },
    });
  });
});
