/**
 * The approval and undo paths of the assistant-change engine (mcp/agent-change/engine.ts), with the store, the journal and the write
 * gate replaced by in-memory doubles. What is pinned here is what a merchant's click may and may not do twice.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withStore: vi.fn(async () => []),
}));
vi.mock('@api/lib/definer', () => ({ lookupStore: vi.fn(async () => ({ id: 's1' })) }));
vi.mock('@api/lib/store-scoped-read', () => ({
  runInStoreTenantContext: (_id: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/mcp/merchant-auth', () => ({
  liveKeyPrincipal: vi.fn(async () => ({ userId: 'owner', role: 'store_admin', name: 'Key' })),
}));
vi.mock('@api/mcp/merchant-write', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertMerchantWriteEnabled: vi.fn(async () => undefined),
}));
vi.mock('@api/mcp/run-as-merchant', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertMerchantMay: vi.fn(async () => undefined),
  writeMerchantAudit: vi.fn(async () => undefined),
}));
vi.mock('@api/mcp/agent-change/settings', () => ({
  loadAgentApprovalSettings: vi.fn(async () => ({
    priceDropPercent: 30,
    couponPercent: 40,
    couponFixedMinor: 50000,
    windowHours: 24,
    productsPerHour: 20,
  })),
}));
const adapters = vi.hoisted(() => ({
  planFor: vi.fn(),
  readLive: vi.fn(async () => ({})),
  applyInverse: vi.fn(async () => undefined),
}));
vi.mock('@api/mcp/agent-change/adapters', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...adapters,
}));
const store = vi.hoisted(() => ({
  requests: new Map<string, Record<string, unknown>>(),
  applied: new Map<string, Record<string, unknown>>(),
}));
vi.mock('@api/mcp/agent-change/journal', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getRequest: vi.fn(async (_s: string, id: string) => {
    const r = store.requests.get(id);
    return r ? structuredClone(r) : null;
  }),
  putRequest: vi.fn(async (_s: string, r: Record<string, unknown>) => {
    store.requests.set(r.id as string, structuredClone(r));
  }),
  moveRequest: vi.fn(async (_s: string, id: string, from: string, to: string) => {
    const r = store.requests.get(id);
    if (!r || r.status !== from) return false;
    r.status = to;
    return true;
  }),
  listRequests: vi.fn(async () => []),
  listApplied: vi.fn(async () => []),
  putApplied: vi.fn(async (_s: string, r: Record<string, unknown>) => {
    store.applied.set(r.id as string, structuredClone(r));
  }),
  getApplied: vi.fn(async (_s: string, id: string) => store.applied.get(id) ?? null),
  markUndone: vi.fn(async (_s: string, id: string, now: number) => {
    const a = store.applied.get(id);
    if (!a || a.undoneAt !== undefined) return false;
    a.undoneAt = now;
    return true;
  }),
  unmarkUndone: vi.fn(async () => true),
  bumpCounter: vi.fn(async () => 1),
}));

import { AppError } from '@api/middleware/error-handler';
import { writeMerchantAudit } from '@api/mcp/run-as-merchant';
import { approveRequest, requestOutcome, undoChange } from '@api/mcp/agent-change/engine';
import type { WriteToolSpec } from '@api/mcp/merchant-write';
import type { ZodRawShape } from 'zod/v3';

type Spec = WriteToolSpec<ZodRawShape>;
const STORE = { id: 's1', name: 'S', slug: 's', currency: 'EGP', domain: null };
const ACTOR = { userId: 'owner', role: 'store_admin' };

const refundSpec = (run: Spec['run']): Spec =>
  ({
    name: 'admin_complete_return',
    description: '',
    input: {},
    roles: ['store_admin'],
    audit: {
      action: 'return.completed',
      resourceType: 'return',
      resourceId: (a: { returnId: string }) => a.returnId,
    },
    run,
  }) as unknown as Spec;

const openRequest = () =>
  store.requests.set('r1', {
    id: 'r1',
    storeId: 's1',
    userId: 'owner',
    status: 'open',
    createdAt: Date.now(),
    args: { returnId: 'ret1', refundMethod: 'original' },
    agent: { keyId: 'k1', tool: 'admin_complete_return', label: 'R-1', fields: {}, reasons: [] },
  });

async function seenHash(spec: Spec): Promise<string> {
  // A first click with a wrong hash returns the live view and its hash, as the page would have shown it.
  const out = await approveRequest(STORE, 'r1', 'stale-hash', ACTOR, () => spec);
  if (out.status !== 'changed') throw new Error(`expected changed, got ${out.status}`);
  return out.view.viewHash as string;
}

beforeEach(() => {
  store.requests.clear();
  store.applied.clear();
  vi.mocked(writeMerchantAudit)
    .mockReset()
    .mockResolvedValue(undefined as never);
  adapters.planFor.mockReset().mockResolvedValue({
    cls: 'pending',
    plan: {
      label: 'R-1',
      fields: { status: { before: 'approved', after: 'completed' } },
      reasons: ['refund'],
      productChange: false,
      undoNote: 'A refund cannot be undone from here.',
      inverse: async () => null,
    },
  });
});

describe('an approval is bound to the money the merchant saw', () => {
  const refundPlan = (amount: number) => ({
    cls: 'pending',
    plan: {
      label: 'R-1',
      fields: {
        status: { before: 'received', after: 'completed' },
        refundAmount: { before: null, after: amount },
      },
      reasons: ['refund'],
      productChange: false,
      undoNote: 'A refund cannot be undone from here.',
      inverse: async () => null,
    },
  });

  it('a refund that grew after the card was shown is refused with the new amount, and nothing runs', async () => {
    openRequest();
    const run = vi.fn(async () => ({ ok: true }));
    const spec = refundSpec(run);
    adapters.planFor.mockResolvedValue(refundPlan(100000));
    const shown = await seenHash(spec);

    adapters.planFor.mockResolvedValue(refundPlan(150000)); // another return / refund landed meanwhile
    const out = await approveRequest(STORE, 'r1', shown, ACTOR, () => spec);
    expect(out.status).toBe('changed');
    if (out.status === 'changed') {
      expect((out.view.fields as Record<string, { after: unknown }>).refundAmount.after).toBe(
        150000
      );
      expect(out.view.viewHash).not.toBe(shown);
    }
    expect(run).not.toHaveBeenCalled();
    expect(store.requests.get('r1')?.status).toBe('open');
  });

  it('the same amount approves', async () => {
    openRequest();
    const run = vi.fn(async () => ({ ok: true }));
    const spec = refundSpec(run);
    adapters.planFor.mockResolvedValue(refundPlan(100000));
    const shown = await seenHash(spec);
    const out = await approveRequest(STORE, 'r1', shown, ACTOR, () => spec);
    expect(out.status).not.toBe('changed');
  });
});

describe('approving a request applies it at most once', () => {
  it('a run that throws part way closes the request as failed; a second click cannot apply it again', async () => {
    openRequest();
    const run = vi.fn(async () => {
      throw new Error('provider timeout after the refund was sent');
    });
    const spec = refundSpec(run);
    const hash = await seenHash(spec);

    await expect(approveRequest(STORE, 'r1', hash, ACTOR, () => spec)).rejects.toThrow(
      'provider timeout'
    );
    expect(store.requests.get('r1')?.status).toBe('failed');

    const again = await approveRequest(STORE, 'r1', hash, ACTOR, () => spec);
    expect(again).toEqual({ status: 'gone', reason: 'not_open' });
    expect(run).toHaveBeenCalledTimes(1);

    const told = await requestOutcome('s1', 'k1', 'r1');
    expect(told?.status).toBe('failed_while_applying');
    expect(String(told?.note)).toMatch(/part of it may have happened/);
  });

  it('a run that throws is still closed as failed when the failed audit cannot be written', async () => {
    openRequest();
    const spec = refundSpec(async () => {
      throw new Error('boom');
    });
    const hash = await seenHash(spec);
    vi.mocked(writeMerchantAudit).mockImplementation(async (_c, phase) => {
      if (phase === 'failed') throw new Error('audit down');
    });
    await expect(approveRequest(STORE, 'r1', hash, ACTOR, () => spec)).rejects.toThrow('boom');
    expect(store.requests.get('r1')?.status).toBe('failed');
  });

  it('a failure BEFORE the run (the audit log is down) changes nothing, so the request opens again', async () => {
    openRequest();
    const run = vi.fn(async () => ({}));
    const spec = refundSpec(run);
    const hash = await seenHash(spec);
    vi.mocked(writeMerchantAudit).mockRejectedValueOnce(new Error('audit down'));

    const err = await approveRequest(STORE, 'r1', hash, ACTOR, () => spec).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(503);
    expect(run).not.toHaveBeenCalled();
    expect(store.requests.get('r1')?.status).toBe('open');
  });

  it('a target that left the store is a 404 to the merchant, not a 500', async () => {
    openRequest();
    const spec = refundSpec(async () => {
      throw new AppError(404, 'NOT_FOUND', 'Return not found');
    });
    const hash = await seenHash(spec);
    const err = await approveRequest(STORE, 'r1', hash, ACTOR, () => spec).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(404);
    expect(store.requests.get('r1')?.status).toBe('failed');
  });
});

describe('undo names the record it puts back', () => {
  it("a coupon change's undo audit carries the coupon id, not an empty resource", async () => {
    const spec = {
      name: 'admin_update_coupon',
      roles: ['store_admin'],
      audit: { action: 'coupon.updated', resourceType: 'coupon' },
    } as unknown as Spec;
    store.applied.set('c1', {
      id: 'c1',
      storeId: 's1',
      appliedAt: Date.now(),
      undo: 'reversible',
      inverse: {
        tool: 'mcp:admin_update_coupon',
        args: { kind: 'coupon_deactivate', couponId: 'cp9' },
      },
      agent: {
        keyId: 'k1',
        tool: 'admin_update_coupon',
        resourceId: 'cp9',
        guard: {},
        state: 'done',
      },
    });
    expect(await undoChange(STORE, 'c1', ACTOR, () => spec)).toEqual({ status: 'undone' });
    const call = vi.mocked(writeMerchantAudit).mock.calls.at(-1)!;
    expect(call[0].audit.resourceId).toBe('cp9');
  });
});

describe('a stock undo moves back exactly what the change moved', () => {
  it("reads the amount from the tool's own history row, so a later sale is not undone with it", async () => {
    const real = await vi.importActual<typeof import('@api/mcp/agent-change/adapters')>(
      '@api/mcp/agent-change/adapters'
    );
    const { ProductService } = await import('@api/services/product.service');
    // Stock read at plan time: 10. The change adds 5 (history 10 -> 15); a sale lands before anything reads the product again.
    const getById = vi.spyOn(ProductService, 'getById').mockResolvedValue({
      id: 'p1',
      name: 'Mug',
      inventory: 10,
    } as never);
    const ctx = {
      store: STORE,
      auth: {} as never,
      inStore: <T>(fn: () => Promise<T>) => fn(),
    };
    const env = {
      settings: {} as never,
      priceReference: (_id: string, _key: string, live: number) => live,
      windowComplete: true,
    };
    const { plan } = await real.planFor(
      'admin_adjust_inventory',
      ctx,
      { adjustment: { productId: 'p1', quantity: 5, type: 'manual_add' } },
      env
    );
    getById.mockResolvedValue({ id: 'p1', name: 'Mug', inventory: 14 } as never); // one sold since
    const inv = await plan.inverse(
      { result: { history: { previousStock: 10, newStock: 15 } } },
      ctx as never
    );
    expect(inv).toEqual({ kind: 'stock_delta', productId: 'p1', delta: -5 });

    // No history row: no undo, rather than a guess from a later read.
    expect(await plan.inverse({ result: {} }, ctx as never)).toBeNull();
    getById.mockRestore();
  });
});
