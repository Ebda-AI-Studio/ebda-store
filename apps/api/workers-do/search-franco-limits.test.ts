import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Ruling CF-SCHEMA-8: a Durable Object's SQLite binds at most 100 parameters and a LIKE pattern of at most 50 bytes. The Franco /
// synonym lookup must stay inside both however many words or how long a word the shopper types, and must never turn a search
// that answered into a failure. Also times the lookup on a 3,000-product store.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; message?: string };
const op = async (store: string, name: string, args: object) =>
  (await e.STORE_DO.get(e.STORE_DO.idFromName(store)).moneyOp(
    store,
    name,
    encodeRpc(args)
  )) as Answer;
const out = <T>(a: Answer) => decodeRpc<T>((a as { json: string }).json);
const row = (i: number, name: string, nameAr: string) => ({
  rowIndex: i,
  existingId: null,
  existingSlug: null,
  slug: `s-${i}`,
  fields: {
    name,
    nameAr,
    slug: `s-${i}`,
    price: 1000,
    sku: `K${i}Z`,
    inventory: 5,
    status: 'active',
    trackInventory: true,
  },
  imported: { name },
  categoryIds: null,
  tagIds: null,
  imageUrls: null,
  variants: [],
});
const find = (store: string, raw: string, extra: object = {}, franco?: boolean) =>
  op(store, 'searchProducts', { raw, opts: { scope: 'storefront', limit: 50, franco, ...extra } });

async function seed(store: string, rows: Array<[string, string]>, batch = 500) {
  await op(store, 'cancel', { orderId: 'nope' });
  for (let i = 0; i < rows.length; i += batch) {
    const r = await op(store, 'importBatch', {
      rows: rows.slice(i, i + batch).map(([n, a], j) => row(i + j + 2, n, a)),
      aiFields: ['name'],
      userId: 'u1',
    });
    expect(r.ok).toBe(true);
  }
}

const X60 = 'x'.repeat(60);
const AIN45 = 'ع'.repeat(45);
describe('franco lookup stays inside the Durable Object SQLite limits', () => {
  // every query below has ONE product that must come back: a lookup that fails and falls back to the typed hits finds nothing
  const rows: Array<[string, string]> = [
    ['Gold ring', 'خاتم ذهب'],
    ['Echo Earrings', 'حلق إيكو'],
    ['Crepe abaya', 'عباية كريب'],
    ['Leather handbag', 'شنطة يد جلد'],
    ['Wedding band', 'دبلة زفاف'],
    ['Big set', 'خاتم ذهب حلق سلسلة عباية شنطة جبنة'],
    [`Long ${X60} piece`, 'خاتم طويل'],
    ['Long arabic', `خاتم ${AIN45}`],
  ];
  const cases: Array<[string, string, string]> = [
    ['4 franco words', '5atem dahab 7ala2 silsila', 'Big set'],
    ['5 franco words', '5atem dahab 7ala2 silsila 3abaya', 'Big set'],
    ['6 franco words', '5atem dahab 7ala2 silsila 3abaya shanta', 'Big set'],
    ['7 words (only 6 are used)', '5atem dahab 7ala2 silsila 3abaya shanta gebna', 'Big set'],
    ['60-letter typed word beside a Franco word', `${X60} 5atem`, `Long ${X60} piece`],
    ['long Arabic word with a synonym', `${AIN45} دبلة`, 'Long arabic'],
    ['long Arabic word beside a Franco word', `${AIN45} 5atem`, 'Long arabic'],
  ];
  it.each(cases)('%s: finds its product, as list and as typeahead', async (n, q, want) => {
    const store = `lim-${n.replace(/\W+/g, '-')}`;
    await seed(store, rows);
    for (const extra of [{}, { field: 'name', order: 'featured', limit: 8 }]) {
      const r = await find(store, q, extra);
      expect(r.ok, `${q} ${JSON.stringify(r)}`).toBe(true);
      const ids = out<{ ids: string[] }>(r).ids;
      expect(ids.length, `${n} ${JSON.stringify(extra)}`).toBeGreaterThan(0);
      // the product is identified by its SKU slot: rows are K<index+2>Z
      const sku = `K${rows.findIndex(x => x[0] === want) + 2}Z`;
      const mine = out<{ ids: string[] }>(
        await op(store, 'searchProducts', { raw: sku, opts: { scope: 'admin', limit: 5 } })
      ).ids;
      expect(ids, `${n} ${JSON.stringify(extra)}`).toContain(mine[0]);
    }
  });
  it('quotes, wildcards and a backslash never break the lookup', async () => {
    const store = 'lim-quotes';
    await seed(store, rows);
    const r = await find(store, '5atem "dahab" % _ \\');
    expect(r.ok).toBe(true);
  });
});

// The contract the (removed, Postgres-only) unit test pinned, now on the production runtime: typed hits keep their place,
// the added hits follow without duplicates, admin stays literal, a plain word is looked up by name only (Ruling SEARCH-FRANCO-1).
describe('franco expansion contract on the Durable Object', () => {
  const idOf = async (store: string, sku: string) =>
    out<{ ids: string[] }>(
      await op(store, 'searchProducts', { raw: sku, opts: { scope: 'admin', limit: 5 } })
    ).ids[0]!;

  it('a typed hit stays first, the Arabic spelling adds its product after it, no duplicates; admin stays literal', async () => {
    const store = 'contract-order';
    await seed(store, [
      ['5atem box', 'علبة'],
      ['Gold ring', 'خاتم ذهب'],
    ]);
    const typed = await idOf(store, 'K2Z');
    const added = await idOf(store, 'K3Z');
    const ids = out<{ ids: string[] }>(await find(store, '5atem')).ids;
    expect(ids).toEqual([typed, added]);
    expect(new Set(ids).size).toBe(ids.length);
    const literal = out<{ ids: string[] }>(
      await op(store, 'searchProducts', { raw: '5atem', opts: { scope: 'admin', limit: 50 } })
    ).ids;
    expect(literal).toEqual([typed]);
  });

  it('a plain English word that matches is expanded by name only, never by description', async () => {
    const store = 'contract-name-only';
    await op(store, 'cancel', { orderId: 'nope' });
    const mk = (i: number, name: string, nameAr: string, description?: string) => {
      const r = row(i, name, nameAr);
      if (description) (r.fields as Record<string, unknown>).description = description;
      return r;
    };
    const r = await op(store, 'importBatch', {
      rows: [
        mk(2, 'Shirt plain', 'قميص'),
        mk(3, 'Top one', 'شيرت رجالي'),
        mk(4, 'Top two', 'منتج', 'شيرت قطن مريح'),
      ],
      aiFields: ['name'],
      userId: 'u1',
    });
    expect(r.ok).toBe(true);
    const typed = await idOf(store, 'K2Z');
    const byName = await idOf(store, 'K3Z');
    const byDescription = await idOf(store, 'K4Z');
    const ids = out<{ ids: string[] }>(await find(store, 'shirt', { field: 'doc' })).ids;
    expect(ids).toEqual([typed, byName]);
    expect(ids).not.toContain(byDescription);
  });
});

describe('lookup cost on a 3,000-product store', () => {
  it('prints before/after timings and stays fast', async () => {
    const store = 'lim-3000';
    const words: Array<[string, string]> = [];
    const ar = ['خاتم', 'حلق', 'سلسلة', 'عباية', 'شنطة', 'قلادة', 'اسورة', 'فستان', 'قفطان', 'شال'];
    const en = [
      'Ring',
      'Earrings',
      'Chain',
      'Abaya',
      'Handbag',
      'Necklace',
      'Bracelet',
      'Dress',
      'Kaftan',
      'Shawl',
    ];
    for (let i = 0; i < 3000; i++)
      words.push([`${en[i % 10]} model ${i}`, `${ar[i % 10]} موديل ${i} ${ar[(i * 7) % 10]}`]);
    await seed(store, words);
    const time = async (q: string, franco: boolean) => {
      const t0 = performance.now();
      for (let i = 0; i < 5; i++) await find(store, q, {}, franco);
      return (performance.now() - t0) / 5;
    };
    const lines: string[] = [];
    for (const q of ['5atem', 'ring', 'xyzzyq', '5atem 7ala2 silsila 3abaya', 'ring model']) {
      const before = await time(q, false);
      const after = await time(q, true);
      lines.push(`${q}: before ${before.toFixed(1)} ms, after ${after.toFixed(1)} ms`);
      expect(after).toBeLessThan(400);
    }
    console.log(`TIMING-3000 ${lines.join(' | ')}`);
  }, 120_000);
});
