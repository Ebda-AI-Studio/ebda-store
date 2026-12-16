/**
 * The engine side of the atomic price step (store#1434): an instant assistant PRICE change is handed to the store's Durable Object as ONE
 * step (`applyAssistantPrice`), which judges and writes the price and the journal row together. What the engine must do around it: call it
 * once with the merchant's limit, never run the tool itself for that call, turn "needs approval" into a waiting request carrying the DO's
 * reasons, send a price bundled with other fields to the merchant, and finish the write (caches, catalog event, audit).
 * The step itself, with real concurrency, is tested on workerd: apps/api/workers-do/smart-layer-assistant-price.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) }),
}));
vi.mock('@api/mcp/run-as-merchant', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertMerchantMay: vi.fn(async () => undefined),
  writeMerchantAudit: vi.fn(async () => undefined),
}));
vi.mock('@api/mcp/agent-change/settings', () => ({
  loadAgentApprovalSettings: vi.fn(async () => ({
    priceDropPercent: 20,
    couponPercent: 40,
    couponFixedMinor: 50000,
    windowHours: 24,
    productsPerHour: 20,
  })),
}));

const w = vi.hoisted(() => ({
  price: 10000,
  requests: [] as Array<Record<string, any>>,
  answer: { status: 'applied' } as Record<string, any>,
  calls: [] as Array<Record<string, any>>,
}));

vi.mock('@api/services/product.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ProductService: {
    getById: vi.fn(async () => ({ id: 'p1', name: 'Mug', price: w.price })),
    afterPriceWrite: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/mcp/agent-change/journal', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listApplied: vi.fn(async () => []),
  putApplied: vi.fn(async () => undefined),
  listRequests: vi.fn(async () => w.requests),
  putRequest: vi.fn(async (_s: string, r: Record<string, any>) => {
    w.requests.push(r);
  }),
  bumpCounter: vi.fn(async () => 1),
  applyAssistantPrice: vi.fn(async (_s: string, call: Record<string, any>) => {
    w.calls.push(call);
    return w.answer;
  }),
}));

import { submitAgentWrite } from '@api/mcp/agent-change/engine';
import { ProductService } from '@api/services/product.service';
import { writeMerchantAudit } from '@api/mcp/run-as-merchant';
import type { WriteToolSpec } from '@api/mcp/merchant-write';
import type { ZodRawShape } from 'zod/v3';

type Spec = WriteToolSpec<ZodRawShape>;
const run = vi.fn(async () => ({ productId: 'p1', name: 'Mug', status: 'active' }));
const spec = {
  name: 'admin_update_product',
  description: '',
  input: {},
  roles: ['store_admin'],
  audit: { action: 'product.updated', resourceType: 'product', resourceId: () => 'p1' },
  run,
} as unknown as Spec;
const ctx = () =>
  ({
    store: { id: 's1', name: 'S', slug: 's', currency: 'EGP', domain: null },
    auth: { keyId: 'k1', userId: 'owner', role: 'store_admin' },
    inStore: <T>(fn: () => Promise<T>) => fn(),
  }) as never;
const submit = (changes: Record<string, unknown>) =>
  submitAgentWrite(spec, { productId: 'p1', changes }, ctx());

beforeEach(() => {
  w.requests.length = 0;
  w.calls.length = 0;
  w.answer = {
    status: 'applied',
    id: 'chg1',
    appliedAt: 1_800_000_000_000,
    fields: { price: { before: 10000, after: 8500 } },
    name: 'Mug',
    productStatus: 'active',
  };
  run.mockClear();
  vi.mocked(writeMerchantAudit).mockClear();
  vi.mocked(ProductService.afterPriceWrite).mockClear();
});

describe('an instant price change is one step in the Durable Object', () => {
  it('hands the price to the DO with the merchant limit, never runs the tool, and finishes the write', async () => {
    const out = await submit({ price: 8500 });
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]).toMatchObject({
      storeId: 's1',
      productId: 'p1',
      changes: { price: 8500 },
      priceDropPercent: 20,
      windowMs: 24 * 3_600_000,
    });
    expect(w.calls[0].row).toMatchObject({ tool: 'mcp:admin_update_product', userId: 'owner' });
    expect(run).not.toHaveBeenCalled(); // the DO wrote the price; the Worker never writes it a second time
    expect(out).toMatchObject({
      productId: 'p1',
      name: 'Mug',
      status: 'active',
      change: { id: w.calls[0].row.id, undoable: true }, // the id of the journal row the DO wrote
    });
    expect(ProductService.afterPriceWrite).toHaveBeenCalledWith('s1', 'p1', ['price']);
    const phases = vi.mocked(writeMerchantAudit).mock.calls.map(c => c[1]);
    expect(phases).toEqual(['intent', 'completed']);
  });

  it('when the DO says it needs approval, a request waits with the DO reasons and nothing is written', async () => {
    w.answer = { status: 'needs_approval', reasons: ['price_drop'], fields: {} };
    const out = await submit({ price: 7000 });
    expect(out.status).toBe('pending_approval');
    expect(w.requests).toHaveLength(1);
    expect(w.requests[0].reasons).toEqual(['price_drop']);
    expect(run).not.toHaveBeenCalled();
    expect(ProductService.afterPriceWrite).not.toHaveBeenCalled();
  });

  it('a price sent together with other fields cannot be judged alone: it waits and the DO is not asked', async () => {
    const out = await submit({ price: 9900, isFeatured: true });
    expect(out.status).toBe('pending_approval');
    expect(w.requests[0].reasons).toContain('price_special');
    expect(w.calls).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('the product schema\'s own `namePlaceholder: false` on an update is not "other fields"', async () => {
    await submit({ price: 8500, namePlaceholder: false });
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0].changes).toEqual({ price: 8500 });
  });

  it('a change with no price still runs the ordinary way', async () => {
    await submit({ isFeatured: true });
    expect(w.calls).toHaveLength(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('clearing the compare-at price alone goes through the same step (it is never a cut)', async () => {
    await submit({ compareAtPrice: null });
    expect(w.calls[0].changes).toEqual({ compareAtPrice: null });
  });

  it('a product that left the store is a 404, an invalid price a 400', async () => {
    w.answer = { status: 'not_found' };
    await expect(submit({ price: 9000 })).rejects.toMatchObject({ statusCode: 404 });
    w.answer = { status: 'invalid', code: 'INVALID_DISCOUNT' };
    await expect(submit({ price: 9000 })).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_DISCOUNT',
    });
  });
});
