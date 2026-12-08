/**
 * Product names that are long, or that contain % _ and quotes, on the REAL StoreDO: the card, the confirm and the undo of the assistant must work.
 * A store's Durable Object refuses a LIKE pattern over 50 bytes, so the same-name lookup of a card must not use LIKE (target-identity.ts nameProducts): every
 * name over about 25 Arabic letters (or 49 Latin) gave no card, and the undo of a create or a rename to such a name answered "failed".
 * Also: names that only LOOK the same (a double space, an invisible sign, tatweel, vowel marks) are twins, and a card does not take seconds in a big catalogue.
 * The writes of the services are replaced by a stand-in (the reads are real): this test is about the reads that name the target.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/feature.service', async orig => {
  const real = await orig<typeof import('../src/services/feature.service')>();
  real.featureService.isFeatureEnabled = (async () => true) as never;
  return real;
});

import { runWithRequestDb } from '@ebda/database';
import {
  applyPreview,
  confirmApproval,
  createPreviewRecord,
  issueApproval,
  memoryStorage,
  undoApplied,
  type SmartLayerAdapter,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { changeTools } from '../src/smart-layer/tools/change-tools';
import { forUndoing } from '../src/smart-layer/tools/kit';
import { idOf, seedWorld } from './assistant-world';
import { FIXED, idTarget, longProductName, outsideRecords } from './assistant-card-cases';

const STORE = '47777777-4444-4444-8444-444444444444';
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
const sql = (q: string, ...b: unknown[]) =>
  runInDurableObject(
    stub(),
    (_i, s) =>
      JSON.parse(JSON.stringify(s.storage.sql.exec(q, ...b).toArray())) as Array<
        Record<string, unknown>
      >
  );
const ctx = {
  product: 'store',
  storeId: STORE,
  userId: idTarget.owner,
  role: 'store_admin',
  locale: 'en',
  now: Date.now(),
  conversationId: 'c1',
  authTime: Math.floor(Date.now() / 1000),
  releaseId: 'r1',
} as TurnCtx;
const tools = changeTools();
const storage = memoryStorage();
const make = (list: typeof tools) =>
  ({
    product: 'store',
    tools: () => list,
    storage,
    registry: () => ({
      caps: {
        get: (id: string) => ({
          id,
          status: 'live',
          policy: 'preview',
          undo: 'none',
          appPaths: ['/x'],
        }),
      },
    }),
    controls: async () => ({
      killGlobal: false,
      killProduct: false,
      killedTools: new Set(),
      mode: 'act',
      shadow: false,
    }),
  }) as unknown as SmartLayerAdapter;
const adapter = make(tools);
const undoing = make(tools.map(forUndoing));
/** Reads are the real StoreDO reads; a write returns a stand-in row. */
const withDb = <T>(fn: () => Promise<T>): Promise<T> => {
  const base = outsideRecords(STORE) as Record<string, unknown>;
  const wrap = (m: Record<string, unknown>) =>
    new Proxy(
      {},
      {
        get: (_t, op) =>
          /^(create|update|upsert|delete)/.test(String(op))
            ? async () => ({ id: 'x', count: 1 })
            : m[String(op)],
      }
    );
  const client: unknown = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === 'then'
          ? undefined
          : k === '$transaction'
            ? (f: (c: unknown) => unknown) => f(client)
            : String(k).startsWith('$')
              ? async () => []
              : wrap(base[String(k)] as never),
    }
  );
  return runWithRequestDb(() => client as never, fn);
};
const card = (name: string, raw: unknown) =>
  withDb(async () => {
    const t = tools.find(x => x.name === name)!;
    return createPreviewRecord(adapter, ctx, t, t.args.parse(raw), crypto.randomUUID());
  });
const press = (rec: { id: string; policy: string }) =>
  withDb(async () => {
    if (rec.policy !== 'confirm') return applyPreview(adapter, ctx, rec.id);
    const a = await issueApproval(adapter, ctx, (await storage.getPreview(STORE, rec.id))!);
    return confirmApproval(adapter, ctx, a.approvalId, a.token);
  });
const face = (c: unknown): string =>
  JSON.stringify((c as { summary: unknown; rows: unknown }).rows);
const P = (i: number) => idOf('products', i);
const setNames = (i: number, name: string, ar: string, extra = '') =>
  sql(`UPDATE products SET name = ?, name_ar = ? ${extra} WHERE id = ?`, name, ar, P(i));

const NAMES: Array<[string, string]> = [
  ['long Arabic', 'خاتم ذهب عيار 18 بفص زمرد أخضر'],
  ['long English', 'Handmade 18k Gold Ring with a Green Emerald Stone'],
  ['200 letters', 'خاتم '.repeat(40)],
  ['percent underscore quote', "100% pure_gold ring O'Neil edition with a very long name"],
  ['double quote', 'The "big" ring 50% off_today with a very long name indeed'],
];
const uses = (p: string): Array<[string, unknown]> => [
  ['product_update_fields', { productId: p, price: '650' }],
  ['product_set_status', { productId: p, status: 'draft' }],
  ['product_add_faq', { productId: p, question: 'q', answer: 'a', questionAr: 'q', answerAr: 'a' }],
  ['products_bulk_update', { productIds: [p], pricePercent: -10 }],
  ['product_set_tags', { mode: 'add', productIds: [p], tags: ['x'] }],
  [
    'product_set_categories',
    { mode: 'set', productIds: [p], categoryIds: [idOf('categories', 1)] },
  ],
  ['inventory_adjust', { productId: p, delta: 2 }],
  ['inventory_set_threshold', { productIds: [p], threshold: 3 }],
  ['promotion_create', { name: 'n', type: 'percentage', value: 20, scopeProductIds: [p] }],
];

beforeAll(async () => {
  await seedWorld(STORE, { ...FIXED });
}, 120_000);

describe('names that are long or hold % _ and quotes', () => {
  it('the seeded products really are long (the class test runs all tools with them)', () => {
    for (const lang of ['ar', 'en'] as const)
      for (const i of [1, 2, 7])
        expect(new TextEncoder().encode(longProductName(lang, i)).length).toBeGreaterThan(50);
  });

  for (const [tag, name] of NAMES) {
    it(`${tag}: every tool gives a card, and a create or a rename to it can be confirmed and undone`, async () => {
      await setNames(7, name, name);
      const failed: string[] = [];
      for (const [n, a] of uses(P(7)))
        try {
          await card(n, a);
        } catch (err) {
          failed.push(`${n}: ${String(err).replace(/\s+/g, ' ').slice(0, 160)}`);
        }
      expect(failed).toEqual([]);
      for (const [what, tool, args] of [
        ['create', 'product_create', { nameAr: name, price: '650' }],
        ['rename', 'product_update_fields', { productId: P(8), nameAr: name }],
      ] as Array<[string, string, unknown]>) {
        const r = await press((await card(tool, args)).record);
        expect(r.status, `${what} applied`).toBe('applied');
        const u = await withDb(() =>
          undoApplied(undoing, ctx, (r as { appliedId: string }).appliedId)
        );
        expect(u.status, `${what} undone`).toBe('undone');
      }
    }, 60_000);
  }
});

describe('names that only look the same are twins', () => {
  const PAIRS: Array<[string, string, string]> = [
    ['tatweel', 'خاتم', 'خاتـم'],
    ['double space', 'Red Cap', 'Red  Cap'],
    ['invisible sign', 'Scarf', 'Sca​rf'],
    ['vowel mark', 'شال', 'شَال'],
    ['case and edge spaces', 'Blue Hat', '  blue hat '],
  ];
  for (const [tag, x, y] of PAIRS) {
    it(`${tag}: nothing tells them apart is refused, a different code is shown`, async () => {
      await setNames(7, x, x, ', sku = NULL, price = 5000');
      await setNames(8, y, y, ', sku = NULL, price = 5000');
      for (const i of [7, 8])
        await expect(
          card('product_set_tags', { mode: 'add', productIds: [P(i)], tags: ['x'] })
        ).rejects.toThrow(/TARGET_UNCLEAR|screen/);
      await sql('UPDATE products SET sku = ? WHERE id = ?', 'CODE-A', P(7));
      await sql('UPDATE products SET sku = ? WHERE id = ?', 'CODE-B', P(8));
      const a = await card('product_set_tags', { mode: 'add', productIds: [P(7)], tags: ['x'] });
      const b = await card('product_set_tags', { mode: 'add', productIds: [P(8)], tags: ['x'] });
      expect(face(a.card)).toContain('CODE-A');
      expect(face(b.card)).toContain('CODE-B');
      expect(face(a.card)).not.toBe(face(b.card));
    }, 60_000);
  }
});

describe('a big catalogue', () => {
  it('a card for a product with a common short name stays fast beside 2,000 products that contain it', async () => {
    await setNames(8, 'Ring', 'خاتم', ', sku = NULL');
    const cols = (await sql('PRAGMA table_info("products")')).map(c => String(c.name));
    await runInDurableObject(stub(), (_i, s) => {
      for (let at = 0; at < 2000; at++) {
        const own: Record<string, string> = {
          id: `'${crypto.randomUUID()}'`,
          slug: `'r-${at}'`,
          sku: `'R-${at}'`,
          name: `'Ring model ${at}'`,
          name_ar: `'خاتم موديل ${at}'`,
          barcode: 'NULL',
        };
        s.storage.sql.exec(
          `INSERT INTO products (${cols.map(c => `"${c}"`).join(',')}) SELECT ${cols.map(c => own[c] ?? `"${c}"`).join(',')} FROM products WHERE id = ?`,
          P(7)
        );
      }
    });
    const args = { mode: 'add', productIds: [P(8)], tags: ['x'] };
    await card('product_set_tags', args); // warm
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      await card('product_set_tags', args);
      runs.push(performance.now() - t0);
    }
    const best = Math.round(Math.min(...runs));
    // measured 2026-12-08 on a Mac: 36 ms (the LIKE version took 3,052 ms)
    expect(best, `5 runs: ${runs.map(Math.round)} ms`).toBeLessThan(300);
  }, 180_000);
});
