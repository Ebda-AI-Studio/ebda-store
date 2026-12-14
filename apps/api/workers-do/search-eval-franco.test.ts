import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { EVAL_SHOPS, type EvalClass } from './search-eval-set';

// Ruling SEARCH-EVAL-FRANCO-1: the fixed storefront search set (search-eval-set.ts, five shop types) through the REAL store DO
// index on workerd: Franco with digits and with letters, Egyptian words, plain queries that must not change, nonsense that must
// stay empty. Deterministic keyword leg only: no AI, no embedding is involved or stubbed. `franco: false` is the pre-change
// engine, so the same run prints the hit rate before and after. The floors below make the test FAIL if the hit rate drops.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (store: string, name: string, args: object) =>
  (await e.STORE_DO.get(e.STORE_DO.idFromName(store)).moneyOp(
    store,
    name,
    encodeRpc(args)
  )) as Answer;
const out = <T>(a: Answer) => decodeRpc<T>((a as { json: string }).json);
const row = (
  rowIndex: number,
  key: string,
  p: { name: string; nameAr: string; searchTerms: string | null; description?: string }
) => ({
  rowIndex,
  existingId: null,
  existingSlug: null,
  slug: `slug-${key}`,
  fields: {
    name: p.name,
    nameAr: p.nameAr,
    slug: `slug-${key}`,
    price: 1000,
    sku: `K${rowIndex}Z`,
    inventory: 5,
    status: 'active',
    trackInventory: true,
    ...(p.searchTerms ? { searchTerms: p.searchTerms } : {}),
    ...(p.description ? { description: p.description } : {}),
  },
  imported: { name: p.name },
  categoryIds: null,
  tagIds: null,
  imageUrls: null,
  variants: [],
});

type RunResult = {
  score: Score;
  misses: string[];
  answers: Map<string, string[]>;
  /** the typeahead (field 'name', featured order, 8) answers the first expected product of every Franco / Egyptian query */
  typeahead: { n: number; hit: number };
};
type Score = Record<EvalClass, { hit: number; n: number; noisy: number }>;
const FLOORS: Record<EvalClass, number> = {
  'franco-digit': 1,
  'franco-letters': 1,
  egyptian: 1,
  plain: 1,
  nonsense: 1,
};

async function run(franco: boolean): Promise<RunResult> {
  const answers = new Map<string, string[]>();
  const typeahead = { n: 0, hit: 0 };
  const score = Object.fromEntries(
    (Object.keys(FLOORS) as EvalClass[]).map(c => [c, { hit: 0, n: 0, noisy: 0 }])
  ) as Score;
  const misses: string[] = [];
  for (const shop of EVAL_SHOPS) {
    const store = `eval-${shop.shop}-${franco ? 'on' : 'off'}`;
    await op(store, 'cancel', { orderId: 'nope' }); // binds the store
    const ids = new Map<string, string>(); // id -> key
    for (const [i, p] of shop.products.entries()) {
      const r = await op(store, 'importBatch', {
        rows: [row(i + 2, p.key, p)],
        aiFields: ['name'],
        userId: 'u1',
      });
      expect(r.ok, `${shop.shop}/${p.key}`).toBe(true);
    }
    // map ids to keys through the SKU (admin search matches the SKU)
    for (const [i, p] of shop.products.entries()) {
      const r = out<{ ids: string[] }>(
        await op(store, 'searchProducts', { raw: `K${i + 2}Z`, opts: { scope: 'admin', limit: 5 } })
      );
      expect(r.ids, p.key).toHaveLength(1);
      ids.set(r.ids[0]!, p.key);
    }
    for (const q of shop.queries) {
      const r = out<{ ids: string[] }>(
        await op(store, 'searchProducts', {
          raw: q.q,
          opts: { scope: 'storefront', limit: 50, franco },
        })
      );
      const got = r.ids.map(id => ids.get(id)!);
      answers.set(`${shop.shop}:${q.q}`, got);
      if (q.cls !== 'plain' && q.cls !== 'nonsense') {
        const t = out<{ ids: string[] }>(
          await op(store, 'searchProducts', {
            raw: q.q,
            opts: { scope: 'storefront', field: 'name', order: 'featured', limit: 8, franco },
          })
        );
        typeahead.n++;
        if (t.ids.some(id => q.expect.includes(ids.get(id)!))) typeahead.hit++;
      }
      const complete = q.expect.every(k => got.includes(k));
      const noisy = q.only ? got.some(k => !q.only!.includes(k)) : false;
      const s = score[q.cls];
      s.n++;
      if (complete && !noisy) s.hit++;
      if (noisy) s.noisy++;
      if (!complete || noisy)
        misses.push(`${shop.shop}: "${q.q}" expected [${q.expect}] got [${got}]`);
    }
  }
  return { score, misses, answers, typeahead };
}

const fmt = (s: Score) =>
  (Object.keys(s) as EvalClass[]).map(c => `${c} ${s[c].hit}/${s[c].n}`).join(' | ');

describe('storefront search eval set (5 shop types, real DO index)', () => {
  it('meets the floor per class with Franco and synonyms on; prints the before/after', async () => {
    const before = await run(false);
    const after = await run(true);
    console.log(`SEARCH-EVAL before: ${fmt(before.score)}`);
    console.log(`SEARCH-EVAL after : ${fmt(after.score)}`);
    console.log(
      `SEARCH-EVAL typeahead before ${before.typeahead.hit}/${before.typeahead.n} after ${after.typeahead.hit}/${after.typeahead.n}`
    );
    console.log(`SEARCH-EVAL misses after:\n${after.misses.join('\n')}`);
    for (const c of Object.keys(FLOORS) as EvalClass[])
      expect(
        after.score[c].hit / after.score[c].n,
        `${c}: ${after.misses.join('; ')}`
      ).toBeGreaterThanOrEqual(FLOORS[c]);
    expect(after.typeahead.hit).toBe(after.typeahead.n);
    expect(after.typeahead.hit).toBeGreaterThan(before.typeahead.hit);
    // the change helps the classes it targets and costs the others nothing
    for (const c of ['franco-digit', 'franco-letters', 'egyptian'] as const)
      expect(after.score[c].hit).toBeGreaterThan(before.score[c].hit);
    for (const c of ['plain', 'nonsense'] as const)
      expect(after.score[c].hit).toBeGreaterThanOrEqual(before.score[c].hit);
    // a typed query that already matched (English words, SKUs, sizes, numbers) answers the SAME products (ties sort by a random id per store, so the sets are compared)
    for (const shop of EVAL_SHOPS)
      for (const q of shop.queries.filter(x => x.cls === 'plain' || x.cls === 'nonsense'))
        expect(
          [...after.answers.get(`${shop.shop}:${q.q}`)!].sort(),
          `${shop.shop}:${q.q}`
        ).toEqual([...before.answers.get(`${shop.shop}:${q.q}`)!].sort());
  });
});
