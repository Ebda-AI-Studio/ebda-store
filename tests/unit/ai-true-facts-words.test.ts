/**
 * TRUE-FACTS-1: words with two meanings are a claim only in their claim meaning; Arabic words match as words;
 * the delivery clause reads "Delivery, 2-4 days" as one promise; the retry respects the quota.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  findForbiddenClaims,
  guardFields,
  type ShopFacts,
} from '../../apps/api/src/lib/ai/true-facts';

const egyptOnly: ShopFacts = { deliversIn: ['Egypt'] };
const noSettings: ShopFacts = { deliversIn: [] };
const none = 'Plain product';
const ids = (text: string, facts: ShopFacts, source = none) =>
  findForbiddenClaims(text, { facts, sourceText: source });

describe('words with two meanings: only the claim meaning is a claim', () => {
  it('charging: a charger in the source is charging, not shipping; "fast shipping" is still caught', () => {
    expect(ids('شحن سريع', egyptOnly, 'Phone charger with cable. Fast charging')).toEqual([]);
    expect(ids('شحن سريع للبطارية', egyptOnly, 'باور بانك')).toEqual([]);
    expect(ids('شحن سريع لكل مصر', egyptOnly, none)).toContain('speed');
  });
  it('new arrivals: وصول / وصل حديثا is not delivery', () => {
    expect(ids('وصول', noSettings, 'New arrivals')).toEqual([]);
    expect(ids('وصل حديثا إلى المتجر', noSettings, none)).toEqual([]);
    expect(ids('وصول جديد', noSettings, none)).toEqual([]);
    expect(ids('وصول الطلب خلال يومين', egyptOnly, none)).toContain('speed');
  });
  it('قطر as a measure is not Qatar; "توصيل لقطر" still is', () => {
    expect(ids('بقطر 20 سم', egyptOnly, none)).toEqual([]);
    expect(ids('قطر 20 سم', egyptOnly, 'diameter 20 cm')).toEqual([]);
    expect(ids('توصيل لقطر', egyptOnly, none)).toContain('region');
  });
  it('جلد as skin is not leather; "جلد طبيعي" still is', () => {
    expect(ids('للعناية بالجلد', egyptOnly, 'skin care cream')).toEqual([]);
    expect(ids('جلد طبيعي', egyptOnly, 'عناية بالبشرة')).toEqual([]);
    expect(ids('جلد طبيعي', egyptOnly, none)).toContain('material');
  });
  it('original / أصلي is one group', () => {
    expect(ids('منتج أصلي', egyptOnly, 'original design')).toEqual([]);
    expect(ids('منتج أصلي', egyptOnly, none)).toContain('quality');
    expect(ids('original product', egyptOnly, none)).toContain('quality');
  });
});

describe('Arabic words match as words', () => {
  it('no match inside another word', () => {
    expect(ids('مجلد المستندات', egyptOnly)).toEqual([]);
    expect(ids('صوفا مريحة', egyptOnly)).toEqual([]);
    expect(ids('قطرة العين', egyptOnly)).toEqual([]);
    expect(ids('الصف الخامسة', egyptOnly)).toEqual([]);
  });
  it('the usual prefixes and endings still match', () => {
    expect(ids('بالقطن', egyptOnly)).toContain('material');
    expect(ids('والجلد', egyptOnly)).toContain('material');
    expect(ids('للصوف', egyptOnly)).toContain('material');
    expect(ids('قطنية', egyptOnly)).toContain('material');
  });
});

describe('the delivery clause', () => {
  it('"Delivery, 2-4 days" is one promise and is caught', () => {
    expect(ids('Delivery, 2-4 days', egyptOnly)).toContain('speed');
  });
  it('one delivery word in the source allows only the same claim', () => {
    const src = 'Ships in a box';
    expect(ids('Ships in a box', egyptOnly, src)).toEqual([]);
    expect(ids('Fast shipping everywhere', egyptOnly, src)).toEqual(
      expect.arrayContaining(['speed', 'nationwide'])
    );
    expect(ids('Fast shipping everywhere', noSettings, src).length).toBeGreaterThan(0);
  });
});

describe('the retry respects the quota', () => {
  it('over the cap: no second call, the offending field is dropped', async () => {
    const gen = vi.fn(async () => ({
      title: 'Basic tee',
      description: 'Free shipping across Egypt',
    }));
    const r = await guardFields(
      gen,
      { facts: egyptOnly, sourceText: 'Basic tee' },
      {
        beforeRetry: async () => {
          throw new Error('quota');
        },
      }
    );
    expect(gen).toHaveBeenCalledTimes(1);
    expect(r.retried).toBe(false);
    expect(r.fields).toEqual({ title: 'Basic tee', description: '' });
  });
});
