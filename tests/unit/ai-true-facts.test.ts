/**
 * AI texts state only what the shop's own facts say (Ruling TRUE-FACTS-1).
 * Pure checks: the real false promises seen on a live shop, in English and Arabic, against shops that
 * deliver only in Egypt, abroad too, or have no delivery settings.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  TRUE_FACTS_RULE,
  findForbiddenClaims,
  renderShopFacts,
  guardFields,
  type ShopFacts,
} from '../../apps/api/src/lib/ai/true-facts';

const egyptOnly: ShopFacts = { deliversIn: ['Egypt'] };
const alsoAbroad: ShopFacts = { deliversIn: ['Egypt', 'Kuwait'] };
const noSettings: ShopFacts = { deliversIn: [] };
const tee = 'Basic tee. Short sleeves.';

const ids = (text: string, facts: ShopFacts, source = tee) =>
  findForbiddenClaims(text, { facts, sourceText: source });

describe('findForbiddenClaims: the sentences seen live', () => {
  const live = [
    'Fast shipping across Egypt and the GCC',
    'Delivery to all Arab countries',
    'Free shipping available across Egypt',
    'Premium cotton blend',
    'cotton',
    'High quality material',
    'For men and women',
  ];
  for (const s of live) {
    it(`flags "${s}" for a shop that delivers only in Egypt`, () => {
      expect(ids(s, egyptOnly).length).toBeGreaterThan(0);
    });
  }
  const liveAr = [
    'شحن سريع لجميع أنحاء مصر ودول الخليج',
    'توصيل لكل الدول العربية',
    'شحن مجاني لكل مصر',
    'قطن فاخر',
    'خامة عالية الجودة',
    'للرجال والنساء',
  ];
  for (const s of liveAr) {
    it(`flags "${s}"`, () => {
      expect(ids(s, egyptOnly).length).toBeGreaterThan(0);
    });
  }
  it('flags the region by name', () => {
    expect(ids('We deliver to Saudi Arabia and the UAE', egyptOnly)).toContain('region');
    expect(ids('نوصل السعودية والإمارات', egyptOnly)).toContain('region');
  });
  it('flags percentages, prices and discounts', () => {
    expect(ids('Get 20% off today', egyptOnly)).toContain('percent');
    expect(ids('Only 250 EGP', egyptOnly)).toContain('price');
    expect(ids('بس 250 جنيه', egyptOnly)).toContain('price');
    expect(ids('خصم خاص', egyptOnly)).toContain('discount');
  });
  it('flags warranty, returns, origin, certificates', () => {
    expect(ids('2 year warranty', egyptOnly)).toContain('warranty');
    expect(ids('Easy returns within 14 days', egyptOnly)).toContain('returns');
    expect(ids('Made in Italy', egyptOnly)).toContain('origin');
    expect(ids('Certified organic', egyptOnly)).toContain('certificate');
  });
});

describe('findForbiddenClaims: delivery area', () => {
  it('allows a country the shop really delivers to', () => {
    expect(ids('We deliver to Kuwait', alsoAbroad)).toEqual([]);
    expect(ids('We deliver to Kuwait', egyptOnly)).toContain('region');
  });
  it('a shop with no delivery settings gets no delivery words at all', () => {
    expect(ids('We deliver to your door', noSettings)).toContain('delivery-no-facts');
    expect(ids('شحن لكل مكان', noSettings)).toContain('delivery-no-facts');
    expect(ids('Cotton tee in two colours', noSettings, 'cotton tee two colours')).toEqual([]);
  });
  it('plain delivery in Egypt is fine when the shop delivers in Egypt', () => {
    expect(ids('We deliver in Egypt', egyptOnly)).toEqual([]);
  });
  it('never claims the whole country, speed or free delivery, even with settings', () => {
    expect(ids('We deliver all over Egypt', egyptOnly)).toContain('nationwide');
    expect(ids('Same-day delivery in Cairo', egyptOnly)).toContain('speed');
    expect(ids('Delivery is free', egyptOnly)).toContain('free-delivery');
    expect(ids('توصيل مجاني', egyptOnly)).toContain('free-delivery');
  });
});

describe('findForbiddenClaims: the product own words allow plain product words', () => {
  it('cotton in the merchant description allows cotton, in either language', () => {
    const src = 'Soft cotton tee for men';
    expect(ids('A soft cotton tee', egyptOnly, src)).toEqual([]);
    expect(ids('تيشيرت قطن', egyptOnly, src)).toEqual([]);
    expect(ids('A soft linen tee', egyptOnly, src)).toContain('material');
  });
  it('a product without any material gets no material', () => {
    expect(ids('A cotton tee', egyptOnly, 'tee')).toContain('material');
    expect(ids('A simple tee in black', egyptOnly, 'tee black')).toEqual([]);
  });
  it('audience words in the name are allowed', () => {
    expect(ids('Shirt for men', egyptOnly, "Men's shirt")).toEqual([]);
    expect(ids('Shirt for men and women', egyptOnly, "Men's shirt")).toContain('audience');
  });
  it('plain text without claims passes', () => {
    expect(
      ids(
        'Black t-shirt with a round neck, size list on the page.',
        egyptOnly,
        'black t-shirt round neck'
      )
    ).toEqual([]);
    expect(ids('تيشيرت أسود برقبة دائرية', egyptOnly, 'تيشيرت أسود برقبة دائرية')).toEqual([]);
  });
});

describe('renderShopFacts and the rule', () => {
  it('names the delivery countries, or says there are none', () => {
    expect(renderShopFacts(egyptOnly)).toMatch(/Egypt/);
    expect(renderShopFacts(noSettings)).toMatch(/no delivery/i);
  });
  it('the rule forbids inventing and never invites GCC', () => {
    expect(TRUE_FACTS_RULE).toMatch(/only the given facts/i);
    expect(TRUE_FACTS_RULE).toMatch(/delivery area/i);
  });
});

describe('guardFields: retry once, then drop', () => {
  const ctx = { facts: egyptOnly, sourceText: tee };
  it('keeps a clean answer without a retry', async () => {
    const gen = vi.fn(async () => ({ title: 'Basic tee' }));
    const r = await guardFields(gen, ctx);
    expect(r.fields).toEqual({ title: 'Basic tee' });
    expect(gen).toHaveBeenCalledTimes(1);
  });
  it('retries once naming the hit (not the text), and keeps the corrected answer', async () => {
    const gen = vi
      .fn<(note?: string) => Promise<Record<string, string>>>()
      .mockResolvedValueOnce({ title: 'Premium cotton tee' })
      .mockResolvedValueOnce({ title: 'Basic tee' });
    const r = await guardFields(gen, ctx);
    expect(gen).toHaveBeenCalledTimes(2);
    expect(gen.mock.calls[1][0]).toMatch(/material/);
    expect(gen.mock.calls[1][0]).not.toMatch(/Premium cotton/);
    expect(r.fields.title).toBe('Basic tee');
  });
  it('still a hit: the field is emptied, the clean field stays, the hit is counted', async () => {
    const gen = vi.fn(async () => ({
      title: 'Basic tee',
      description: 'Free shipping across Egypt',
    }));
    const onDrop = vi.fn();
    const r = await guardFields(gen, ctx, onDrop);
    expect(gen).toHaveBeenCalledTimes(2);
    expect(r.fields).toEqual({ title: 'Basic tee', description: '' });
    expect(r.dropped).toEqual({ description: expect.arrayContaining(['free-delivery']) });
    expect(JSON.stringify(onDrop.mock.calls)).not.toMatch(/Free shipping/);
  });
});
