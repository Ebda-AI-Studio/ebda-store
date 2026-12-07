/** The assistant finds a product BY NAME (Arabic, English, Franco through alternatives) and never picks one when more than one fits. */
import { describe, expect, it } from 'vitest';
import type { TurnCtx } from '@ebda/shared/smart-layer';
import { readTools } from '@api/smart-layer/tools/read.tools';
import { findRawMoney } from '@api/smart-layer/money';

const ctx = (role = 'store_admin'): TurnCtx => ({
  product: 'store',
  storeId: '11111111-1111-4111-8111-111111111111',
  userId: 'u1',
  role,
  locale: 'ar',
  now: 1,
  conversationId: 'c',
  releaseId: 'r',
});
const P = (id: string, name: string, nameAr: string, price: number, extra = {}) => ({
  id,
  name,
  nameAr,
  price,
  images: [{ url: 'https://cdn.example/' + id + '.jpg' }],
  variants: [],
  ...extra,
});
const CATALOG = [
  P('a', 'Plain ring', 'خاتم سادة', 60000),
  P('b', 'Plain ring gold', 'خاتم سادة دهب', 90000),
  P('c', 'Silver chain', 'سلسلة فضة', 45000),
];
// stands in for the store's own search: a word-AND over the English and Arabic names (Franco only matches through the merchant's own search terms)
const search = async (_s: string, q: string) => {
  const words = q.toLowerCase().split(/\s+/);
  const hits = CATALOG.filter(p =>
    words.every(w => `${p.name} ${p.nameAr}`.toLowerCase().includes(w))
  );
  return { products: hits, total: hits.length };
};
const find = async (a: Record<string, unknown>, role?: string) => {
  const t = readTools({
    helpSearch: async () => [],
    registry: { caps: new Map() } as never,
    assistantCapability: 'ai.merchant-assistant',
    findProducts: search,
  }).find(x => x.name === 'find_product')!;
  return (await t.read!(ctx(role), t.args.parse(a) as never)) as {
    count: number;
    needsChoice: boolean;
    matches: Array<Record<string, unknown>>;
  };
};

describe('find_product', () => {
  it('one exact name: one match, no question, with photo, price in words and variant count', async () => {
    const r = await find({ query: 'خاتم سادة' });
    // "خاتم سادة" is a part of two names, but exactly one IS that name
    expect(r.needsChoice).toBe(false);
    expect(r.matches[0]).toMatchObject({
      id: 'a',
      price: '600 EGP',
      photo: 'https://cdn.example/a.jpg',
    });
    expect(findRawMoney(r)).toEqual([]);
  });
  it('a partial name that fits two products asks, and offers both', async () => {
    const r = await find({ query: 'plain' });
    expect(r.count).toBe(2);
    expect(r.needsChoice).toBe(true);
    expect(r.matches.map(m => m.id)).toEqual(['a', 'b']);
  });
  it('English works the same', async () => {
    const r = await find({ query: 'silver chain' });
    expect(r.needsChoice).toBe(false);
    expect(r.matches[0]!.id).toBe('c');
  });
  it('Franco: the model also sends the Arabic and English spelling and the results are joined once', async () => {
    const franco = await find({ query: 'sol7a khatem' });
    expect(franco.count).toBe(0);
    const r = await find({ query: 'khatem sada', alternatives: ['خاتم سادة', 'plain ring'] });
    expect(r.matches.map(m => m.id).sort()).toEqual(['a', 'b']);
    expect(r.needsChoice).toBe(false); // the Arabic spelling is exactly product a's name
  });
  it('nothing fits: count 0, nothing to pick', async () => {
    const r = await find({ query: 'ساعة' });
    expect(r).toMatchObject({ count: 0, matches: [] });
  });
  it('a role without product access gets nothing', async () => {
    await expect(find({ query: 'plain' }, 'nobody')).rejects.toThrow();
  });
});
