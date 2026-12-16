/**
 * Two overlapping price cuts by the assistant on ONE product (store#1434 review): the second call reads the journal, then the first call
 * runs completely, then the second reads the live price. Without a compare-and-set on the product's journal head it would be judged
 * against a journal that does not know the first cut (and a live price that already carries it), and a 30 percent total cut would run
 * at once. With it, the stale write is refused, the call is judged again against the new journal, and it waits.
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
  price: 100,
  applied: new Map<string, Record<string, any>>(),
  requests: [] as Array<Record<string, any>>,
  /** when set, the next product read waits for `release` after announcing `entered` */
  hold: null as null | { entered: () => void; release: Promise<void> },
  moved: 0,
}));

vi.mock('@api/services/product.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ProductService: {
    getById: vi.fn(async () => {
      const h = w.hold;
      if (h) {
        w.hold = null;
        const read = { id: 'p1', name: 'Mug', price: w.price }; // the stale read: taken BEFORE the first call ran
        h.entered();
        await h.release;
        return { ...read, price: w.price }; // ...but the live price is read AFTER it (the race)
      }
      return { id: 'p1', name: 'Mug', price: w.price };
    }),
  },
}));
vi.mock('@api/mcp/agent-change/journal', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  const liveRows = (since: number) =>
    [...w.applied.values()].filter(
      r => r.appliedAt >= since && r.undoneAt === undefined && r.agent.state !== 'failed'
    );
  return {
    ...real,
    listApplied: vi.fn(async (_s: string, since: number) =>
      structuredClone(liveRows(since)).sort((a, b) => b.appliedAt - a.appliedAt)
    ),
    putApplied: vi.fn(async (_s: string, r: Record<string, any>) => {
      w.applied.set(r.id, structuredClone(r));
    }),
    // the Durable Object's atomic compare-and-set, with the same head rule
    putAppliedIfHead: vi.fn(
      async (
        _s: string,
        r: Record<string, any>,
        productId: string,
        expected: string | null,
        since: number
      ) => {
        const rows = liveRows(since)
          .filter(x => x.agent.productId === productId)
          .sort((a, b) => a.appliedAt - b.appliedAt || (a.id < b.id ? -1 : 1));
        const head = rows.at(-1)?.id ?? null;
        if (head !== expected) {
          w.moved++;
          return { ok: false, head };
        }
        w.applied.set(r.id, structuredClone(r));
        return { ok: true, head: r.id };
      }
    ),
    getApplied: vi.fn(async (_s: string, id: string) => w.applied.get(id) ?? null),
    markUndone: vi.fn(async () => true),
    listRequests: vi.fn(async () => w.requests),
    putRequest: vi.fn(async (_s: string, r: Record<string, any>) => {
      w.requests.push(r);
    }),
    bumpCounter: vi.fn(async () => 1),
  };
});

import { submitAgentWrite } from '@api/mcp/agent-change/engine';
import type { WriteToolSpec } from '@api/mcp/merchant-write';
import type { ZodRawShape } from 'zod/v3';

type Spec = WriteToolSpec<ZodRawShape>;
const spec = {
  name: 'admin_update_product',
  description: '',
  input: {},
  roles: ['store_admin'],
  audit: { action: 'product.updated', resourceType: 'product', resourceId: () => 'p1' },
  run: async (a: { changes: { price: number } }) => {
    w.price = a.changes.price;
    return { productId: 'p1' };
  },
} as unknown as Spec;

const ctx = () =>
  ({
    store: { id: 's1', name: 'S', slug: 's', currency: 'EGP', domain: null },
    auth: { keyId: 'k1', userId: 'owner', role: 'store_admin' },
    inStore: <T>(fn: () => Promise<T>) => fn(),
  }) as never;

const cut = (price: number) =>
  submitAgentWrite(spec, { productId: 'p1', changes: { price } }, ctx());
const waits = (r: Record<string, unknown>) => r.status === 'pending_approval';

beforeEach(() => {
  w.price = 100;
  w.applied.clear();
  w.requests.length = 0;
  w.moved = 0;
  w.hold = null;
});

describe('overlapping assistant cuts on one product', () => {
  it('a first cut inside the limit runs at once', async () => {
    expect(waits(await cut(81))).toBe(false);
    expect(w.price).toBe(81);
  });

  it('the second of two overlapping cuts that together pass the limit waits, and does not run', async () => {
    let entered!: () => void;
    const enteredP = new Promise<void>(r => (entered = r));
    let release!: () => void;
    w.hold = { entered, release: new Promise<void>(r => (release = r)) };

    // B starts first: it reads the (empty) journal, then stops at the product read
    const b = cut(70);
    await enteredP;
    // A runs completely meanwhile: 100 -> 81 (19 percent, allowed)
    expect(waits(await cut(81))).toBe(false);
    expect(w.price).toBe(81);
    // B resumes with a live price that already carries A's cut and a journal that did not know it
    release();
    const rb = await b;

    expect(waits(rb)).toBe(true); // 100 -> 70 is 30 percent from the merchant's price: the merchant decides
    expect(w.price).toBe(81); // B changed nothing
    expect(w.moved).toBeGreaterThanOrEqual(1); // the stale write was refused and the call judged again
  });
});
