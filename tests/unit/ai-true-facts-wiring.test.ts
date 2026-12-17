/**
 * TRUE-FACTS-1 wiring: the SEO writer drops a claim after one retry; the old instructions that invited GCC / invented
 * facts are gone from every file that holds a model instruction; the brand facts keep Egypt as the region.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const generate = vi.fn();
vi.mock('@ebda/database', () => ({
  prisma: { aiUsage: { aggregate: vi.fn().mockResolvedValue({ _sum: {} }), create: vi.fn() } },
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../apps/api/src/config', () => ({
  config: { googleAiKey: 'k', aiFeaturesEnabled: true, aiDailyTokenBudgetPerStore: 1e9 },
}));
vi.mock('../../apps/api/src/lib/ai/gemini-keys', () => ({
  GeminiFailoverClient: class {
    getGenerativeModel() {
      return { generateContent: generate };
    }
  },
}));
vi.mock('../../apps/api/src/lib/ai-quota', () => ({
  assertAiQuota: vi.fn(async () => ({ release: async () => undefined })),
  storeAiCapFactor: async () => 1,
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { AIService } from '../../apps/api/src/services/ai.service';
import { normalizeBrandFacts } from '../../apps/api/src/lib/ai/brand-facts';

const answer = (o: object) => ({
  response: {
    text: () => JSON.stringify(o),
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 },
  },
});
const seo = (over: object = {}) => ({
  title: 'Black Tee',
  titleAr: 'تيشيرت أسود',
  description: 'A black tee with a round neck.',
  descriptionAr: 'تيشيرت أسود برقبة دائرية.',
  keywords: ['black tee', 'تيشيرت'],
  ...over,
});
const input = {
  storeId: 's1',
  kind: 'product' as const,
  storeName: 'Shop',
  entityName: 'Black Tee',
};

beforeEach(() => generate.mockReset());

describe('suggestSeo: claims outside the facts', () => {
  it('retries once naming the rule, and keeps the clean second answer', async () => {
    generate
      .mockResolvedValueOnce(
        answer(seo({ description: 'Premium cotton blend. Fast shipping across Egypt and the GCC' }))
      )
      .mockResolvedValueOnce(answer(seo()));
    const r = await AIService.suggestSeo(input);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(String(generate.mock.calls[1][0])).toMatch(/not in the facts/);
    expect(String(generate.mock.calls[1][0])).not.toMatch(/Premium cotton blend/);
    expect(r.suggestion.description).toBe('A black tee with a round neck.');
  });
  it('still a claim after the retry: that field stays empty, the clean ones are kept', async () => {
    const bad = seo({
      descriptionAr: 'توصيل لكل الدول العربية',
      keywords: ['black tee', 'gcc shipping'],
    });
    generate.mockResolvedValue(answer(bad));
    const r = await AIService.suggestSeo(input);
    expect(r.suggestion.descriptionAr).toBe('');
    expect(r.suggestion.keywords).toEqual(['black tee']);
    expect(r.suggestion.title).toBe('Black Tee');
  });
  it('cotton in the merchant description allows cotton in the text', async () => {
    generate.mockResolvedValue(
      answer(seo({ description: 'A soft cotton tee.', descriptionAr: 'تيشيرت قطن ناعم.' }))
    );
    const r = await AIService.suggestSeo({ ...input, entityDescription: 'Soft cotton tee' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(r.suggestion.description).toBe('A soft cotton tee.');
  });
});

describe('brand facts', () => {
  it('a region the store does not operate in is not stored; Egypt is', () => {
    expect(normalizeBrandFacts({ location: 'Egypt', region: 'GCC', currency: 'EGP' })).toEqual({
      location: 'Egypt',
      currency: 'EGP',
    });
    expect(normalizeBrandFacts({ region: 'Egypt' })).toEqual({ region: 'Egypt' });
  });
});

describe('no instruction invites the old claims', () => {
  const root = join(__dirname, '../../apps/api/src');
  const files = [
    'services/ai.service.ts',
    'lib/inngest/functions/bulk-ai-aeo.ts',
    'lib/inngest/functions/bulk-ai-geo.ts',
    'lib/inngest/functions/bulk-ai-recommendations.ts',
    ...readdirSync(join(root, 'lib/ai'))
      .filter(f => f.endsWith('.ts') && f !== 'true-facts.ts')
      .map(f => `lib/ai/${f}`),
  ];
  const old = [
    /Egypt \+ GCC/,
    /Egypt city, governorates, GCC/,
    /"region": "GCC"/,
    /Egyptian\/GCC/,
    /general store policy that is always safe/,
    /e\.g\. "cotton", "summer"/,
  ];
  for (const f of files)
    it(`${f} has none of the old phrases`, () => {
      const src = readFileSync(join(root, f), 'utf8');
      for (const re of old) expect(src).not.toMatch(re);
    });
  it('every shopper-facing writer carries the shared rule', () => {
    for (const f of [
      'services/ai.service.ts',
      'lib/inngest/functions/bulk-ai-aeo.ts',
      'lib/inngest/functions/bulk-ai-geo.ts',
      'lib/ai/product-faq-generator.ts',
      'lib/ai/product-meta-aeo-generator.ts',
      'lib/ai/product-excerpt-generator.ts',
      'lib/ai/product-tag-suggester.ts',
    ])
      expect(readFileSync(join(root, f), 'utf8')).toMatch(/TRUE_FACTS_RULE/);
  });
});
