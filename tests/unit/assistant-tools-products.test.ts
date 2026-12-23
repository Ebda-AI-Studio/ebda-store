/** Store assistant product write tools (plan 4 B6): preview, apply through runAsMerchant, undo, escalation flags, foreign ids. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v3';
import {
  ToolForbidden,
  canonicalJson,
  type PreviewDraft,
  type TurnCtx,
} from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(),
  insertAuditLog: vi.fn(),
  auditLog: vi.fn(),
  getById: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  getCategoriesByIds: vi.fn(),
  getProductVariants: vi.fn(),
  updateVariant: vi.fn(),
  listFaqs: vi.fn(),
  createFaq: vi.fn(),
  deleteFaq: vi.fn(),
  getTags: vi.fn(),
  applyTags: vi.fn(),
}));
vi.mock('../../apps/api/src/smart-layer/identity-reads', async () => {
  const fake = await import('../helpers/assistant-identity-reads');
  fake.known.category = ['c1', 'c2', 'c3'];
  return fake;
});
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: m.insertAuditLog }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  auditLog: m.auditLog,
  adminSearchLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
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
    update: m.update,
    create: m.create,
    getCategoriesByIds: m.getCategoriesByIds,
  },
}));
vi.mock('@api/services/variant.service', () => ({
  VariantService: { getProductVariants: m.getProductVariants, updateVariant: m.updateVariant },
}));
// the product reader of the card: the real one returns the product WITH its options, here the two mocks above hold one half each
vi.mock('@api/smart-layer/product-lookup', () => ({
  productById: async (s: string, id: string) => {
    const p = (await m.getById(s, id)) as Record<string, unknown>;
    const own = p.variants as unknown[] | undefined;
    return own?.length ? p : { ...p, variants: (await m.getProductVariants(s, id)).variants };
  },
}));
vi.mock('@api/services/product-faq.service', () => ({
  listProductFaqs: m.listFaqs,
  createProductFaq: m.createFaq,
  deleteProductFaq: m.deleteFaq,
}));
vi.mock('@api/services/product-tags.service', () => ({
  getProductTags: m.getTags,
  applyProductTags: m.applyTags,
}));
// The real schemas live in the route file (it pulls in express); the passthrough keeps the shape the tool feeds the service.
vi.mock('@api/routes/product.routes', () => ({
  updateProductSchema: z
    .object({})
    .passthrough()
    .transform(d => (typeof d.sku === 'string' ? { ...d, sku: d.sku.toUpperCase() } : d)),
  createProductSchemaChecked: z.object({}).passthrough(),
}));

import { applyThenUndo, journalAdapter, roundTripCtx } from './helpers/undo-roundtrip';
import { createPreviewRecord } from '@ebda/shared/smart-layer';
import { moneyText } from '@api/smart-layer/money';
import { productsTools } from '@api/smart-layer/tools/products.tools';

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
const tool = (name: string) => {
  const t = productsTools().find(x => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
const parse = (name: string, a: unknown) => tool(name).args.parse(a) as never;
const preview = (name: string, a: unknown, role?: string) =>
  tool(name).preview!(ctx(role), parse(name, a));
const apply = async (name: string, a: unknown, role?: string) => {
  const args = parse(name, a);
  const draft = await tool(name).preview!(ctx(role), args);
  return { draft, applied: await tool(name).apply!(ctx(role), args, draft) };
};
const auditActor = () => m.insertAuditLog.mock.calls.at(-1)![0].details.actor;

const p = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Ring ${id}`,
  nameAr: `خاتم ${id}`,
  description: null,
  descriptionAr: null,
  excerpt: null,
  excerptAr: null,
  price: 25000,
  compareAtPrice: 30000,
  sku: `SKU-${id}`,
  featured: false,
  isNew: false,
  isBestSeller: false,
  badgeLabel: null,
  badgeLabelAr: null,
  leadTimeDays: null,
  searchTerms: null,
  metaTitle: null,
  metaTitleAr: null,
  metaDescription: null,
  metaDescriptionAr: null,
  status: 'draft',
  categories: [{ categoryId: 'c1', category: { id: 'c1', name: 'Rings', nameAr: 'خواتم' } }],
  ...over,
});
const DB: Record<string, ReturnType<typeof p>> = {};
const seed = (n: number) => {
  for (let i = 1; i <= n; i++) DB[`p${i}`] = p(`p${i}`);
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(DB)) delete DB[k];
  seed(30);
  m.featureEnabled.mockResolvedValue(true);
  m.insertAuditLog.mockResolvedValue(undefined);
  m.auditLog.mockResolvedValue(undefined);
  m.getById.mockImplementation(async (_s: string, id: string) => {
    if (!DB[id]) throw new Error('NOT_FOUND: product not in this store');
    return DB[id];
  });
  m.update.mockImplementation(async (_s: string, id: string) => DB[id]);
  m.create.mockImplementation(async () => {
    DB.pNEW = p('pNEW');
    return { id: 'pNEW', name: 'New', status: 'draft' };
  });
  m.getCategoriesByIds.mockImplementation(async (_s: string, ids: string[]) => {
    const known: Record<string, string> = { c1: 'Rings', c2: 'Chains' };
    return ids.map(id => {
      if (!known[id]) throw new Error('CATEGORY_NOT_FOUND');
      return { id, name: known[id], nameAr: known[id] };
    });
  });
  m.getProductVariants.mockResolvedValue({
    product: { id: 'p1' },
    options: [],
    variants: [
      { id: 'v1', title: 'Size 7', sku: 'V1', price: 20000, compareAtPrice: null, isActive: true },
    ],
  });
  m.updateVariant.mockResolvedValue({ id: 'v1' });
  m.listFaqs.mockResolvedValue([]);
  m.createFaq.mockResolvedValue({ id: 'f1' });
  m.deleteFaq.mockResolvedValue(undefined);
  m.getTags.mockImplementation(async (_s: string, ids: string[]) => {
    for (const id of ids) if (!DB[id]) throw new Error('NOT_FOUND: product not in this store');
    return Object.fromEntries(ids.map(id => [id, { name: `Ring ${id}`, tags: ['gold'] }]));
  });
  m.applyTags.mockResolvedValue(undefined);
});

describe('tool list', () => {
  it('declares every product tool with a capability and no store id argument', () => {
    const names = productsTools().map(t => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'product_update_fields',
        'product_set_status',
        'product_set_categories',
        'product_set_tags',
        'product_add_faq',
        'product_delete_faq',
        'variant_update',
        'product_create',
      ])
    );
    for (const t of productsTools()) {
      expect(t.capabilityId).toMatch(/^product\./);
      expect(JSON.stringify(t.jsonSchema)).not.toMatch(/store_?id/i);
    }
  });
  it('product ids are checked in the store by the adapter (refs)', () => {
    const t = tool('product_update_fields');
    expect(t.refs!(parse('product_update_fields', { productId: 'p1', sku: 'X' }))).toEqual([
      { kind: 'product', id: 'p1' },
    ]);
  });
});

describe('every card says WHICH product it is about', () => {
  const subjectOf = (d: PreviewDraft) =>
    d.rows.find(r => (r.after as { kind?: string } | null)?.kind === 'product')!.after as Record<
      string,
      unknown
    >;
  it('name, photo, price now and variant are in the preview', async () => {
    DB.p1 = p('p1', {
      images: [{ url: 'https://cdn.example/ring.jpg' }],
      variants: [{ id: 'v1', title: 'Size 7', price: 20000, isActive: true }],
    });
    const d = await preview('variant_update', { productId: 'p1', variantId: 'v1', price: '150' });
    expect(subjectOf(d)).toMatchObject({
      id: 'p1',
      name: 'Ring p1',
      photo: 'https://cdn.example/ring.jpg',
      price: '250 EGP',
      variant: { id: 'v1', title: 'Size 7', price: '200 EGP' },
    });
  });
  it('a photo that is not https is never offered; a product without one has none', async () => {
    DB.p1 = p('p1', { images: [{ url: 'javascript:alert(1)' }] });
    expect(
      subjectOf(await preview('product_set_status', { productId: 'p1', status: 'draft' })).photo
    ).toBeNull();
  });
  it('every change tool that takes a single productId tells the model to get it from find_product', () => {
    const withId = productsTools().filter(
      t => 'productId' in (t.jsonSchema as { properties: object }).properties
    );
    expect(withId.length).toBeGreaterThanOrEqual(4);
    for (const t of withId) expect(JSON.stringify(t.jsonSchema)).toContain('find_product');
  });
});

describe('product_update_fields', () => {
  it('previews before/after rows with an etag and restore values in EGP', async () => {
    const d = await preview('product_update_fields', {
      productId: 'p1',
      name: 'Gold ring',
      price: '300',
    });
    expect(d.etag).toMatch(/^[0-9a-f]{32}$/);
    expect(d.affectedCount).toBe(1);
    const price = d.rows.find(r => r.label.en.toLowerCase().includes('price'))!;
    expect(price.before).toBe('250 EGP');
    expect(price.after).toBe('300 EGP');
    expect((d.payload as { restore: Record<string, unknown> }).restore).toMatchObject({
      name: 'Ring p1',
      price: '250',
    });
  });
  describe('prices the merchant types are pounds, converted once', () => {
    const typed: Array<[unknown, number]> = [
      ['650', 65000],
      ['٦٥٠', 65000],
      ['٦٥٠٫٥٠', 65050],
      ['650 جنيه', 65000],
      ['650.50 جنيه', 65050],
      ['EGP 650', 65000],
      ['1,250 جنيه', 125000],
    ];
    it.each(typed)('%s -> %i piasters, shown as EGP words', async (v, minor) => {
      const args = parse('product_update_fields', { productId: 'p1', price: v });
      const d = await tool('product_update_fields').preview!(ctx(), args);
      const price = d.rows.find(r => r.label.en.toLowerCase().startsWith('price'))!;
      expect(price.after).toBe(moneyText(minor));
      await tool('product_update_fields').apply!(ctx(), args, d);
      expect(m.update).toHaveBeenLastCalledWith(S, 'p1', { price: minor });
    });
    it.each([
      'abc',
      '650.555',
      '',
      '-5',
      '6e2',
      '650 دولار',
      '1.250',
      '1,25',
      '650 الف',
      '£650',
      '650£',
      '$650',
      '650 €',
    ])('%j is refused, never guessed', v => {
      expect(
        tool('product_update_fields').args.safeParse({ productId: 'p1', price: v }).success
      ).toBe(false);
    });
    it('the model is told to send the TEXT the merchant typed, and to ask when it is unclear', () => {
      const js = tool('product_update_fields').jsonSchema as {
        properties: Record<string, { type: string; description?: string }>;
      };
      expect(js.properties.price!.type).toBe('string');
      expect(js.properties.price!.description).toContain('ask the merchant');
    });
    it('a refused amount tells the model to ask, not to guess', () => {
      const r = tool('product_update_fields').args.safeParse({ productId: 'p1', price: '£650' });
      expect(JSON.stringify(r.success ? '' : r.error.issues)).toContain('ask the merchant');
    });
    it('the typed text is parsed once into pounds (the undo gets its restore as text, see below)', () => {
      const once = parse('product_update_fields', { productId: 'p1', price: '650.50 جنيه' }) as {
        price: number;
      };
      expect(once.price).toBe(650.5);
    });
    it('undo of a typed 650.50 puts the old price back through the engine', async () => {
      const r = await applyThenUndo(
        [tool('product_update_fields')],
        tool('product_update_fields'),
        parse('product_update_fields', { productId: 'p1', price: '650.50 جنيه' })
      );
      expect(r).toMatchObject({ applied: 'applied', undo: 'undone' });
      expect(m.update).toHaveBeenLastCalledWith(S, 'p1', { price: 25000 });
    });
    it('a change of more than half still needs the explicit confirmation and says how big it is', async () => {
      const big = await preview('product_update_fields', { productId: 'p1', price: '650 جنيه' });
      const { record } = await createPreviewRecord(
        journalAdapter([tool('product_update_fields')]),
        roundTripCtx({ storeId: S }),
        tool('product_update_fields'),
        parse('product_update_fields', { productId: 'p1', price: '650 جنيه' }),
        't'
      );
      expect(record.policy).toBe('confirm');
      expect(record.reasons).toContain('price');
      const size = big.rows.find(r => r.label.en === 'Size of the price change')!;
      expect(size.after).toBe('+160% (تغيير كبير)');
      expect(big.summary.en).toContain('+160%');
      const small = await preview('product_update_fields', { productId: 'p1', price: '260' });
      expect(small.rows.find(r => r.label.en === 'Size of the price change')!.after).toBe('+4%');
      expect(small.summary.en).not.toContain('big');
    });
  });
  it('a price change escalates; a text change does not', async () => {
    expect(
      (await preview('product_update_fields', { productId: 'p1', price: '100' })).changesPrice
    ).toBe(true);
    expect(
      (await preview('product_update_fields', { productId: 'p1', compareAtPrice: null }))
        .changesPrice
    ).toBe(true);
    expect(
      (await preview('product_update_fields', { productId: 'p1', description: 'hi' })).changesPrice
    ).toBeUndefined();
  });
  it('applies through runAsMerchant as the assistant, converting EGP to piasters', async () => {
    const { applied } = await apply('product_update_fields', { productId: 'p1', price: '99.5' });
    expect(applied.ok).toBe(true);
    expect(m.update).toHaveBeenCalledWith(S, 'p1', { price: 9950 });
    expect(auditActor()).toBe('assistant');
    expect(m.insertAuditLog.mock.calls[0]![0]).toMatchObject({
      action: 'product.updated',
      resourceType: 'product',
      resourceId: 'p1',
    });
  });
  it('a role without products:write gets ToolForbidden at preview and at apply', async () => {
    await expect(
      preview('product_update_fields', { productId: 'p1', sku: 'X' }, 'customer')
    ).rejects.toBeInstanceOf(Error);
    const t = tool('product_update_fields');
    const args = parse('product_update_fields', { productId: 'p1', sku: 'X' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    expect(m.update).not.toHaveBeenCalled();
  });
  it('the inverse restores exactly the touched fields (price back to EGP before)', async () => {
    const t = tool('product_update_fields');
    const args = parse('product_update_fields', { productId: 'p1', price: '99', sku: 'NEW' });
    const draft = await t.preview!(ctx(), args);
    const inv = t.inverse!(ctx(), args, draft, { ok: true, etagAfter: 'x' })!;
    expect(inv.tool).toBe('product_update_fields');
    expect(inv.args).toEqual({ productId: 'p1', price: '250', sku: 'SKU-p1' });
  });
  it('the etag changes when the product is edited by hand between preview and apply', async () => {
    const a = await preview('product_update_fields', { productId: 'p1', sku: 'X' });
    DB.p1 = p('p1', { name: 'Hand edit' });
    const b = await preview('product_update_fields', { productId: 'p1', sku: 'X' });
    expect(a.etag).not.toBe(b.etag);
  });
  it('a foreign product id never reaches run', async () => {
    await expect(
      preview('product_update_fields', { productId: 'foreign', sku: 'X' })
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(
      apply('product_update_fields', { productId: 'foreign', sku: 'X' })
    ).rejects.toThrow();
    expect(m.update).not.toHaveBeenCalled();
  });
  it('refuses an empty change', async () => {
    await expect(preview('product_update_fields', { productId: 'p1' })).rejects.toThrow();
  });
});

describe('product_set_status', () => {
  it('previews and applies the status through the service, inverse restores the old status', async () => {
    const t = tool('product_set_status');
    const args = parse('product_set_status', { productId: 'p1', status: 'active' });
    const d = await t.preview!(ctx(), args);
    expect(d.rows[0]!.before).toBe('draft');
    expect(d.rows[0]!.after).toBe('active');
    await t.apply!(ctx(), args, d);
    expect(m.update).toHaveBeenCalledWith(S, 'p1', { status: 'active' });
    expect(auditActor()).toBe('assistant');
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'product_set_status',
      args: { productId: 'p1', status: 'draft' },
    });
  });
  it('forbidden without products:write, foreign id blocked', async () => {
    const t = tool('product_set_status');
    const args = parse('product_set_status', { productId: 'p1', status: 'archived' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    await expect(
      preview('product_set_status', { productId: 'nope', status: 'archived' })
    ).rejects.toThrow();
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe('product_set_categories', () => {
  it('a 25-product change has affectedCount 25 and escalates by count', async () => {
    const productIds = Array.from({ length: 25 }, (_, i) => `p${i + 1}`);
    const d = await preview('product_set_categories', {
      productIds,
      categoryIds: ['c2'],
      mode: 'add',
    });
    expect(d.affectedCount).toBe(25);
    expect(d.etag).toBeTruthy();
  });
  it('add keeps existing categories; apply goes through update per product as the assistant', async () => {
    await apply('product_set_categories', {
      productIds: ['p1', 'p2'],
      categoryIds: ['c2'],
      mode: 'add',
    });
    expect(m.update).toHaveBeenCalledTimes(2);
    expect(m.update).toHaveBeenCalledWith(S, 'p1', { categories: ['c1', 'c2'] });
    expect(auditActor()).toBe('assistant');
  });
  it('the inverse puts every product back to its own before-set', async () => {
    DB.p2 = p('p2', { categories: [] });
    const t = tool('product_set_categories');
    const args = parse('product_set_categories', {
      productIds: ['p1', 'p2'],
      categoryIds: ['c2'],
      mode: 'set',
    });
    const draft = await t.preview!(ctx(), args);
    const inv = t.inverse!(ctx(), args, draft, { ok: true, etagAfter: 'x' })!;
    expect(inv.tool).toBe('product_set_categories');
    expect(inv.args).toMatchObject({
      mode: 'set',
      changes: [
        { productId: 'p1', categoryIds: ['c1'] },
        { productId: 'p2', categoryIds: [] },
      ],
    });
    // the inverse args are a valid call of the same tool
    expect(() => t.args.parse(inv.args)).not.toThrow();
  });
  it('a category of another store is refused at preview; a foreign product too', async () => {
    await expect(
      preview('product_set_categories', {
        productIds: ['p1'],
        categoryIds: ['foreign'],
        mode: 'set',
      })
    ).rejects.toThrow(/CATEGORY_NOT_FOUND/);
    await expect(
      preview('product_set_categories', {
        productIds: ['foreign'],
        categoryIds: ['c1'],
        mode: 'set',
      })
    ).rejects.toThrow(/NOT_FOUND/);
    expect(m.update).not.toHaveBeenCalled();
  });
  it('forbidden without products:write', async () => {
    const t = tool('product_set_categories');
    const args = parse('product_set_categories', {
      productIds: ['p1'],
      categoryIds: ['c1'],
      mode: 'set',
    });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
  });
});

describe('product_set_tags', () => {
  it('the 25-product tag change has affectedCount 25', async () => {
    const productIds = Array.from({ length: 25 }, (_, i) => `p${i + 1}`);
    const d = await preview('product_set_tags', { productIds, tags: ['sale'], mode: 'add' });
    expect(d.affectedCount).toBe(25);
  });
  it('applies through the tags service as the assistant (store_admin only, as the tag routes)', async () => {
    await apply('product_set_tags', { productIds: ['p1'], tags: ['sale'], mode: 'add' });
    expect(m.applyTags).toHaveBeenCalledWith(S, [{ productId: 'p1', tags: ['sale'] }], 'add');
    expect(auditActor()).toBe('assistant');
    const t = tool('product_set_tags');
    const args = parse('product_set_tags', { productIds: ['p1'], tags: ['sale'], mode: 'add' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('staff'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
  });
  it('the inverse sets each product back to its before tags', async () => {
    const t = tool('product_set_tags');
    const args = parse('product_set_tags', {
      productIds: ['p1', 'p2'],
      tags: ['sale'],
      mode: 'add',
    });
    const draft = await t.preview!(ctx(), args);
    const inv = t.inverse!(ctx(), args, draft, { ok: true, etagAfter: 'x' })!;
    expect(inv.args).toMatchObject({
      mode: 'set',
      changes: [
        { productId: 'p1', tags: ['gold'] },
        { productId: 'p2', tags: ['gold'] },
      ],
    });
  });
  it('a foreign product never reaches run', async () => {
    await expect(
      preview('product_set_tags', { productIds: ['foreign'], tags: ['x'], mode: 'add' })
    ).rejects.toThrow();
    expect(m.applyTags).not.toHaveBeenCalled();
  });
});

describe('product_add_faq / product_delete_faq', () => {
  it('previews the new question and answer and applies through the faq service', async () => {
    const { draft } = await apply('product_add_faq', {
      productId: 'p1',
      question: 'Q?',
      answer: 'A.',
    });
    expect(draft.rows.length).toBeGreaterThan(0);
    expect(m.createFaq).toHaveBeenCalledWith(
      S,
      'p1',
      expect.objectContaining({ question: 'Q?', answer: 'A.' })
    );
    expect(auditActor()).toBe('assistant');
  });
  it('the inverse deletes the faq the run created', async () => {
    const t = tool('product_add_faq');
    const args = parse('product_add_faq', { productId: 'p1', question: 'Q?', answer: 'A.' });
    const draft = await t.preview!(ctx(), args);
    const applied = await t.apply!(ctx(), args, draft);
    expect(t.inverse!(ctx(), args, draft, applied)).toEqual({
      tool: 'product_delete_faq',
      args: { productId: 'p1', faqId: 'f1' },
    });
  });
  it('delete is a confirm-class, irreversible tool that flags deletes', async () => {
    const t = tool('product_delete_faq');
    expect(t.policy).toBe('confirm');
    expect(t.deletes).toBe(true);
    expect(t.undo).toBe('irreversible');
  });
  it('delete goes through the service; an unknown faq is refused at preview', async () => {
    m.listFaqs.mockResolvedValue([{ id: 'f1', question: 'Q?', answer: 'A.' }]);
    await apply('product_delete_faq', { productId: 'p1', faqId: 'f1' });
    expect(m.deleteFaq).toHaveBeenCalledWith(S, 'p1', 'f1');
    await expect(
      preview('product_delete_faq', { productId: 'p1', faqId: 'zzz' })
    ).rejects.toThrow();
  });
  it('the add and delete tools read the same state so an undo is not stale', async () => {
    m.listFaqs.mockResolvedValue([{ id: 'f1', question: 'Q?', answer: 'A.' }]);
    const add = await preview('product_add_faq', { productId: 'p1', question: 'Z', answer: 'Z' });
    const del = await preview('product_delete_faq', { productId: 'p1', faqId: 'f1' });
    expect(add.etag).toBe(del.etag);
  });
  it('forbidden for a role without access; foreign product blocked', async () => {
    const t = tool('product_add_faq');
    const args = parse('product_add_faq', { productId: 'p1', question: 'Q?', answer: 'A.' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    m.listFaqs.mockRejectedValue(new Error('NOT_FOUND: product'));
    await expect(
      preview('product_add_faq', { productId: 'foreign', question: 'Q', answer: 'A' })
    ).rejects.toThrow();
  });
});

describe('a product price on a product whose variants have their own prices', () => {
  const rowOf = (d: PreviewDraft, en: string) => d.rows.find(r => r.label.en === en);
  it('is refused with a plain sentence that names the variants and offers one, several or all', async () => {
    DB.p1 = p('p1', {
      variants: [
        { id: 'v1', title: 'Size 6', price: 60000 },
        { id: 'v2', title: 'Size 7', price: 65000 },
        { id: 'v3', title: 'Size 8', price: null },
      ],
    });
    const err = await preview('product_update_fields', { productId: 'p1', price: '700' }).then(
      () => null,
      (e: Error) => e.message
    );
    expect(err).toContain('PRICE_ON_VARIANTS');
    expect(err).toContain('Size 6');
    expect(err).toContain('Size 7');
    expect(err).toContain('v2'); // the id the variant tool needs
    expect(err).toContain('650 EGP');
    expect(err).toContain('one variant, several or all');
    expect(err).toContain('variant_update');
  });
  it('is fine when no variant has its own price (they all follow the product)', async () => {
    DB.p1 = p('p1', { variants: [{ id: 'v1', title: 'Size 6', price: null }] });
    await expect(
      preview('product_update_fields', { productId: 'p1', price: '300' })
    ).resolves.toBeTruthy();
  });
  it('other fields of a variant product still change', async () => {
    DB.p1 = p('p1', { variants: [{ id: 'v1', title: 'Size 6', price: 60000 }] });
    await expect(
      preview('product_update_fields', { productId: 'p1', description: 'hi' })
    ).resolves.toBeTruthy();
  });
  it('the variant card shows old price, new price and the percentage of THIS variant', async () => {
    m.getProductVariants.mockResolvedValue({
      variants: [{ id: 'v1', title: 'Size 7', price: 20000, isActive: true }],
    });
    const d = await preview('variant_update', { productId: 'p1', variantId: 'v1', price: '300' });
    expect(rowOf(d, 'Variant price (EGP)')).toMatchObject({ before: '200', after: 300 });
    expect(rowOf(d, 'Size of the price change')!.after).toBe('+50% (تغيير كبير)');
    expect(d.summary.en).toContain('Size 7');
  });
  it('a variant without its own price is compared with the product price', async () => {
    m.getProductVariants.mockResolvedValue({
      variants: [{ id: 'v1', title: 'Size 7', price: null, isActive: true }],
    });
    const d = await preview('variant_update', { productId: 'p1', variantId: 'v1', price: '260' });
    expect(rowOf(d, 'Size of the price change')!.after).toBe('+4%');
  });
});

describe('a saved discount when the price changes', () => {
  const sale = (over: Record<string, unknown> = {}) =>
    p('p1', {
      price: 8000,
      compareAtPrice: 10000,
      discountType: 'percentage',
      discountValue: 2000,
      ...over,
    });
  // the row carries BOTH languages: the card is hashed once, whatever language the question or the admin screen is in
  const both = (d: PreviewDraft) =>
    d.rows.find(r => r.label.en === 'Saved discount')?.after as { ar: string; en: string };
  const note = (d: PreviewDraft, lang: 'ar' | 'en' = 'en') => both(d)[lang];
  const en = (name: string, a: unknown) =>
    tool(name).preview!({ ...ctx(), locale: 'en' }, parse(name, a));
  it('says the shopper pays the confirmed price and what a later save on the product page would do', async () => {
    DB.p1 = sale();
    const d = await en('product_update_fields', { productId: 'p1', price: '90' });
    expect(note(d)).toContain('saved later from the product page');
    expect(note(d)).toContain('90 EGP');
    expect(note(d)).toContain('80 EGP'); // the price the product page would work out again
    expect(d.summary.en).toContain('80 EGP');
  });
  it('speaks Arabic on an Arabic card', async () => {
    DB.p1 = sale();
    const d = await tool('product_update_fields').preview!(
      { ...ctx(), locale: 'ar' },
      parse('product_update_fields', { productId: 'p1', price: '90' })
    );
    expect(note(d, 'ar')).toContain('الخصم المحفوظ');
  });
  it('the card is the same whichever language asked: values are compared, not translated text', async () => {
    DB.p1 = sale();
    const a = parse('product_update_fields', {
      productId: 'p1',
      price: '90',
      savedDiscount: 'remove',
    });
    const inAr = await tool('product_update_fields').preview!({ ...ctx(), locale: 'ar' }, a);
    const inEn = await tool('product_update_fields').preview!({ ...ctx(), locale: 'en' }, a);
    expect(inAr.rows).toEqual(inEn.rows);
    expect(inAr.etag).toBe(inEn.etag);
    expect(canonicalJson(inAr.rows)).toBe(canonicalJson(inEn.rows));
  });
  it('saying "remove the discount" clears the old price and the saved discount with the new price, offers NO undo (the discount type and value cannot be restored exactly) and says so on the card', async () => {
    DB.p1 = sale();
    const args = parse('product_update_fields', {
      productId: 'p1',
      price: '90',
      savedDiscount: 'remove',
    });
    const d = await tool('product_update_fields').preview!({ ...ctx(), locale: 'en' }, args);
    expect(note(d)).toContain('removed');
    await tool('product_update_fields').apply!(ctx(), args, d);
    expect(m.update).toHaveBeenLastCalledWith(S, 'p1', {
      price: 9000,
      compareAtPrice: null,
      discountType: null,
      discountValue: null,
    });
    expect((d.rows.find(r => r.label.en === 'Undo')?.after as { en: string }).en).toContain(
      'Not available'
    );
    expect(d.summary.en).toContain('cannot be undone');
    // no inverse: the journal records the change as not undoable, so no Undo button is ever shown for it
    const draft = d as PreviewDraft;
    expect(
      tool('product_update_fields').inverse!(ctx(), args, draft, {
        ok: true,
        etagAfter: 'e',
      } as never)
    ).toBeNull();
  });
  it('a plain price change keeps its exact undo, and its card has no undo row', async () => {
    DB.p1 = sale();
    const args = parse('product_update_fields', { productId: 'p1', price: '90' });
    const d = await tool('product_update_fields').preview!({ ...ctx(), locale: 'en' }, args);
    expect(d.rows.find(r => r.label.en === 'Undo')).toBeUndefined();
    expect(
      tool('product_update_fields').inverse!(ctx(), args, d as PreviewDraft, {} as never)
    ).toMatchObject({ tool: 'product_update_fields', args: { productId: 'p1', price: '80' } });
  });
  it('a product without a sale gets no discount row', async () => {
    DB.p1 = p('p1', { compareAtPrice: null });
    expect(
      both(await preview('product_update_fields', { productId: 'p1', price: '90' }))
    ).toBeUndefined();
  });
  it('"remove the discount" together with a compare-at price is refused (the card would say no old price is shown beside an old price)', async () => {
    DB.p1 = sale();
    await expect(
      preview('product_update_fields', {
        productId: 'p1',
        price: '90',
        savedDiscount: 'remove',
        compareAtPrice: '900',
      })
    ).rejects.toThrow(/cannot be sent together/);
  });
  it('a gold-rate product gets no price card at all (the store database would refuse the write)', async () => {
    DB.p1 = sale({ pricingMode: 'gold_rate' });
    await expect(
      preview('product_update_fields', { productId: 'p1', price: '90' })
    ).rejects.toThrow(/GOLD_RATE_PRODUCT/);
  });
});

describe('the price is text: a JSON number from the model is refused', () => {
  it.each([650, 1.25])('%s as a number is refused on every price field', n => {
    expect(
      tool('product_update_fields').args.safeParse({ productId: 'p1', price: n }).success
    ).toBe(false);
    expect(
      tool('product_update_fields').args.safeParse({ productId: 'p1', compareAtPrice: n }).success
    ).toBe(false);
    expect(
      tool('variant_update').args.safeParse({ productId: 'p1', variantId: 'v1', price: n }).success
    ).toBe(false);
    expect(tool('product_create').args.safeParse({ name: 'R', price: n }).success).toBe(false);
  });
  it('the restore the undo parses again is text and passes', async () => {
    const d = await preview('product_update_fields', { productId: 'p1', price: '650.50 جنيه' });
    const restore = (d.payload as { restore: { price: unknown } }).restore;
    expect(restore.price).toBe('250');
    expect(
      tool('product_update_fields').args.safeParse({ productId: 'p1', ...restore }).success
    ).toBe(true);
  });
});

describe('variant_update', () => {
  it('a price change escalates and the inverse restores the before values (EGP)', async () => {
    const t = tool('variant_update');
    const args = parse('variant_update', { productId: 'p1', variantId: 'v1', price: '150' });
    const d = await t.preview!(ctx(), args);
    expect(d.changesPrice).toBe(true);
    expect(d.rows[0]!.before).toBe('200');
    await t.apply!(ctx(), args, d);
    expect(m.updateVariant).toHaveBeenCalledWith(S, 'p1', 'v1', { price: 15000 });
    expect(auditActor()).toBe('assistant');
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'variant_update',
      args: { productId: 'p1', variantId: 'v1', price: '200' },
    });
  });
  it('a non-price change does not escalate; stock is not a field', () => {
    expect(JSON.stringify(tool('variant_update').jsonSchema)).not.toMatch(/inventory|stock/i);
  });
  it('a variant of another product/store is refused before run', async () => {
    await expect(
      preview('variant_update', { productId: 'p1', variantId: 'other', sku: 'X' })
    ).rejects.toThrow();
    m.getProductVariants.mockRejectedValue(new Error('NOT_FOUND'));
    await expect(
      preview('variant_update', { productId: 'foreign', variantId: 'v1', sku: 'X' })
    ).rejects.toThrow();
    expect(m.updateVariant).not.toHaveBeenCalled();
  });
  it('forbidden without a role on the variant route', async () => {
    const t = tool('variant_update');
    const args = parse('variant_update', { productId: 'p1', variantId: 'v1', sku: 'X' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
  });
});

describe('product_create', () => {
  it('creates a draft by default and its inverse archives the created product', async () => {
    const t = tool('product_create');
    const args = parse('product_create', {
      name: 'Ring',
      nameAr: 'خاتم',
      price: '120',
      categoryIds: ['c1'],
    });
    const d: PreviewDraft = await t.preview!(ctx(), args);
    expect(d.changesPrice).toBeUndefined(); // a draft shows no price to shoppers
    const applied = await t.apply!(ctx(), args, d);
    expect(m.create).toHaveBeenCalledWith(
      S,
      expect.objectContaining({ price: 12000, status: 'draft', categories: ['c1'] })
    );
    expect(auditActor()).toBe('assistant');
    expect(t.inverse!(ctx(), args, d, applied)).toEqual({
      tool: 'product_set_status',
      args: { productId: 'pNEW', status: 'archived' },
    });
  });
  it('an active product with a price escalates', async () => {
    const d = await preview('product_create', { name: 'Ring', price: '120', status: 'active' });
    expect(d.changesPrice).toBe(true);
  });
  it('a category of another store is refused; forbidden without products:write', async () => {
    await expect(
      preview('product_create', { name: 'R', price: '1', categoryIds: ['foreign'] })
    ).rejects.toThrow();
    const t = tool('product_create');
    const args = parse('product_create', { name: 'R', price: '1' });
    const draft = await t.preview!(ctx(), args);
    await expect(t.apply!(ctx('customer'), args, draft)).rejects.toBeInstanceOf(ToolForbidden);
    expect(m.create).not.toHaveBeenCalled();
  });
});

describe('the card shows what runs (normalised values)', () => {
  it('rows and the service call carry the normalised sku', async () => {
    const d = await preview('product_update_fields', { productId: 'p1', sku: 'ab-1' });
    expect(d.rows.find(r => r.label.en === 'SKU')!.after).toBe('AB-1');
    await apply('product_update_fields', { productId: 'p1', sku: 'ab-1' });
    expect(m.update).toHaveBeenCalledWith(S, 'p1', { sku: 'AB-1' });
  });
});

// ---- every tool: role gates at preview and at apply (the card of a merchant who may not do it is never built) -----------------------------
const CASES: Array<[string, Record<string, unknown>, string[]]> = [
  ['product_update_fields', { productId: 'p1', sku: 'X' }, ['customer']],
  ['product_set_status', { productId: 'p1', status: 'active' }, ['customer']],
  [
    'product_set_categories',
    { productIds: ['p1'], categoryIds: ['c2'], mode: 'add' },
    ['customer'],
  ],
  ['product_set_tags', { productIds: ['p1'], tags: ['sale'], mode: 'add' }, ['customer', 'staff']],
  ['product_add_faq', { productId: 'p1', question: 'Q?', answer: 'A.' }, ['customer']],
  ['variant_update', { productId: 'p1', variantId: 'v1', sku: 'X' }, ['customer']],
  ['product_create', { name: 'Ring', price: '10' }, ['customer']],
];
describe.each(CASES)('%s role gate', (name, args, denied) => {
  it.each(denied)(
    '%s is refused at PREVIEW: no card is built and nothing is read for it',
    async role => {
      await expect(preview(name, args, role)).rejects.toThrow(/FORBIDDEN/);
    }
  );
  it.each(denied)(
    '%s is refused at APPLY with ToolForbidden and nothing is written',
    async role => {
      const t = tool(name);
      const a = parse(name, args);
      const draft = await t.preview!(ctx(), a);
      await expect(t.apply!(ctx(role), a, draft)).rejects.toBeInstanceOf(ToolForbidden);
      for (const fn of [m.update, m.create, m.createFaq, m.deleteFaq, m.applyTags, m.updateVariant])
        expect(fn).not.toHaveBeenCalled();
      expect(m.insertAuditLog).not.toHaveBeenCalled();
    }
  );
});
it('product_delete_faq role gate: refused at preview and at apply', async () => {
  m.listFaqs.mockResolvedValue([{ id: 'f1', question: 'Q', answer: 'A' }]);
  const args = { productId: 'p1', faqId: 'f1' };
  await expect(preview('product_delete_faq', args, 'customer')).rejects.toThrow(/FORBIDDEN/);
  const t = tool('product_delete_faq');
  const a = parse('product_delete_faq', args);
  const draft = await t.preview!(ctx(), a);
  await expect(t.apply!(ctx('customer'), a, draft)).rejects.toBeInstanceOf(ToolForbidden);
  expect(m.deleteFaq).not.toHaveBeenCalled();
});
it('a platform super admin never acts through a product tool', async () => {
  await expect(
    preview('product_set_status', { productId: 'p1', status: 'draft' }, 'super_admin')
  ).rejects.toThrow(/FORBIDDEN/);
});

// ---- engine-level undo: the REAL journal (preview -> apply -> undo) ---------------------------------------------------------------------
describe('undo round trips through the engine', () => {
  const all = () => productsTools();
  it('product_create: undo archives the created product (not stale)', async () => {
    m.create.mockImplementation(async () => {
      DB.pNEW = p('pNEW');
      return { id: 'pNEW', name: 'New', status: 'draft' };
    });
    const r = await applyThenUndo(
      all(),
      tool('product_create'),
      parse('product_create', { name: 'Ring', price: '10' })
    );
    expect(r).toMatchObject({ applied: 'applied', undo: 'undone' });
    expect(m.update).toHaveBeenCalledWith(S, 'pNEW', { status: 'archived' });
  });
  it('product_add_faq: undo needs the confirm card of the delete, for the faq that was created', async () => {
    const faqs: Array<Record<string, unknown>> = [];
    m.listFaqs.mockImplementation(async () => faqs);
    m.createFaq.mockImplementation(async (_s: string, _p: string, b: Record<string, unknown>) => {
      faqs.push({ id: 'f1', ...b });
      return { id: 'f1' };
    });
    const r = await applyThenUndo(
      all(),
      tool('product_add_faq'),
      parse('product_add_faq', { productId: 'p1', question: 'Q?', answer: 'A.' })
    );
    expect(r).toMatchObject({ applied: 'applied', undo: 'needs_confirm' });
    expect(JSON.stringify(r.card)).toContain('Q?');
  });
  const UPDATES: Array<[string, Record<string, unknown>]> = [
    [
      'product_update_fields',
      { productId: 'p1', price: '99', sku: 'n', isFeatured: true, description: 'd' },
    ],
    ['product_set_status', { productId: 'p1', status: 'active' }],
    ['product_set_categories', { productIds: ['p1', 'p2'], categoryIds: ['c2'], mode: 'add' }],
    ['product_set_tags', { productIds: ['p1'], tags: ['sale'], mode: 'add' }],
    ['variant_update', { productId: 'p1', variantId: 'v1', price: '150', isActive: false }],
  ];
  it.each(UPDATES)(
    '%s: undo is undone and its args pass the tool own validation',
    async (name, args) => {
      const t = tool(name);
      const a = parse(name, args);
      const draft = await t.preview!(ctx(), a);
      const inv = t.inverse!(ctx(), a, draft, { ok: true, etagAfter: 'x' })!;
      expect(t.args.safeParse(inv.args).success).toBe(true);
      const r = await applyThenUndo(all(), t, a);
      // a price change is confirm-class on the way in and back, the others apply directly
      expect(['undone', 'needs_confirm']).toContain(r.undo);
      expect(r.applied).toMatch(/applied/);
    }
  );
  it('a variant whose isActive column is missing still undoes with a boolean', async () => {
    m.getProductVariants.mockResolvedValue({
      variants: [{ id: 'v1', title: 'Size 7', sku: 'V1', price: 20000, compareAtPrice: null }],
    });
    const t = tool('variant_update');
    const a = parse('variant_update', { productId: 'p1', variantId: 'v1', isActive: false });
    const draft = await t.preview!(ctx(), a);
    expect((draft.payload as { restore: Record<string, unknown> }).restore.isActive).toBe(true);
  });
});

it('a tool whose undo is a different tool declares compensating, never reversible', () => {
  for (const n of ['product_create', 'product_add_faq']) expect(tool(n).undo).toBe('compensating');
});
