/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { storeHost } from '@ebda/shared';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doCreate } from './do-read';

// M11 (register row 1083): the public store payload keeps its FAQs and how-tos, ported from
// tests/integration/public-store-faqs-rls.test.ts (a Postgres RLS regression: the nested select came back empty). On a Durable Object
// store the rows live in the store's own database; this proves the three public entry points (slug, id, host) return the ACTIVE rows
// in order, and never another store's.
let a: Merchant;
let b: Merchant;
type StorePayload = {
  data: { store: { faqs: Array<{ question: string }>; howtos: Array<{ title: string }> } };
};

async function seed(m: Merchant, tag: string) {
  for (let i = 0; i < 3; i++)
    await doCreate(m.storeId, 'StoreFaq', {
      storeId: m.storeId,
      question: `${tag}-Q${i}`,
      answer: `A${i}`,
      orderIndex: i,
    });
  // an inactive row is still filtered out
  await doCreate(m.storeId, 'StoreFaq', {
    storeId: m.storeId,
    question: `${tag}-hidden`,
    answer: 'x',
    orderIndex: 9,
    isActive: false,
  });
  for (let i = 0; i < 2; i++)
    await doCreate(m.storeId, 'StoreHowto', {
      storeId: m.storeId,
      title: `${tag}-How${i}`,
      description: 'd',
      steps: [{ name: 's', text: 't' }],
      orderIndex: i,
    });
}
const expectOwn = (res: { status: number; text: string; json: unknown }, tag: string) => {
  expect(res.status, res.text).toBe(200);
  const store = (res.json as StorePayload).data.store;
  expect(store.faqs.map(f => f.question)).toEqual([`${tag}-Q0`, `${tag}-Q1`, `${tag}-Q2`]);
  expect(store.howtos.map(h => h.title)).toEqual([`${tag}-How0`, `${tag}-How1`]);
};

describe('public store payload FAQs and how-tos on the Worker', () => {
  beforeAll(async () => {
    a = await bootstrapMerchant('pfq-a');
    b = await bootstrapMerchant('pfq-b');
    await seed(a, 'A');
    await seed(b, 'B');
  }, 120_000);

  it('GET /public/stores/:slug returns the active FAQs and how-tos, in order', async () => {
    expectOwn(await call(`/public/stores/${a.slug}`), 'A');
  });

  it('GET /public/stores/:id returns the same', async () => {
    expectOwn(await call(`/public/stores/${a.storeId}`), 'A');
  });

  it('GET /public/store/resolve by host returns the same', async () => {
    expectOwn(
      await call('/public/store/resolve', { headers: { 'x-store-domain': storeHost(a.slug) } }),
      'A'
    );
  });

  it("never returns another store's FAQs or how-tos", async () => {
    const res = await call(`/public/stores/${a.slug}`);
    const store = (res.json as StorePayload).data.store;
    expect(store.faqs.map(f => f.question).join()).not.toContain('B-');
    expect(store.howtos.map(h => h.title).join()).not.toContain('B-');
  });
});
