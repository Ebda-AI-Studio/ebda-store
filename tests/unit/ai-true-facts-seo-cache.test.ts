/**
 * TRUE-FACTS-1: a suggestion with an emptied field is never cached; an old cached one that breaks the check is not
 * served; keywords are judged one by one; translate() is never refused for claims.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const generate = vi.fn();
const cache = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@ebda/database', () => ({
  prisma: { aiUsage: { aggregate: vi.fn().mockResolvedValue({ _sum: {} }), create: vi.fn() } },
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({ redis: cache }));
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

const usage = { promptTokenCount: 1, candidatesTokenCount: 1 };
const answer = (o: object) => ({
  response: { text: () => JSON.stringify(o), usageMetadata: usage },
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

beforeEach(() => {
  generate.mockReset();
  cache.get.mockReset().mockResolvedValue(null);
  cache.set.mockReset().mockResolvedValue(undefined);
});

describe('suggestSeo: cache and keywords', () => {
  it('a suggestion with an emptied field is not cached', async () => {
    generate.mockResolvedValue(answer(seo({ descriptionAr: 'توصيل لكل الدول العربية' })));
    const r = await AIService.suggestSeo(input);
    expect(r.suggestion.descriptionAr).toBe('');
    expect(cache.set).not.toHaveBeenCalled();
  });
  it('a clean suggestion is cached', async () => {
    generate.mockResolvedValue(answer(seo()));
    await AIService.suggestSeo(input);
    expect(cache.set).toHaveBeenCalledTimes(1);
  });
  it('an old cached suggestion that breaks the check is not served', async () => {
    cache.get.mockResolvedValueOnce(
      JSON.stringify(seo({ description: 'Fast shipping across Egypt and the GCC' }))
    );
    generate.mockResolvedValue(answer(seo()));
    const r = await AIService.suggestSeo(input);
    expect(r.cached).toBe(false);
    expect(r.suggestion.description).toBe('A black tee with a round neck.');
  });
  it('each keyword is judged by itself: only the bad one goes', async () => {
    generate.mockResolvedValue(answer(seo({ keywords: ['black tee', 'gcc shipping', 'تيشيرت'] })));
    const r = await AIService.suggestSeo(input);
    expect(r.suggestion.keywords).toEqual(['black tee', 'تيشيرت']);
  });
});

describe('translate: never refused for claims', () => {
  it.each([
    ['New arrivals', 'وصول'],
    ['fast charging', 'شحن سريع'],
    ['diameter 20 cm', 'قطر 20 سم'],
    ['skin care', 'جلد'],
    ['original', 'أصلي'],
  ])('"%s" -> "%s" comes back after ONE call', async (text, out) => {
    generate.mockResolvedValue({ response: { text: () => out, usageMetadata: usage } });
    const r = await AIService.translate({
      storeId: 's1',
      text,
      from: 'en',
      to: 'ar',
      kind: 'name' as never,
    });
    expect(r.translation).toBe(out);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
