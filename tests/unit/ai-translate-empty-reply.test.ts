/**
 * Standard ai-agents section 3: an empty or blocked model reply is a failure, never a translation. It must not be cached
 * (a cached empty string would be served as a good answer for the cache window) and the caller sees an error.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const generate = vi.fn();
const redisSet = vi.fn().mockResolvedValue(undefined);
vi.mock('@ebda/database', () => ({
  prisma: { aiUsage: { aggregate: vi.fn().mockResolvedValue({ _sum: {} }), create: vi.fn() } },
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { get: vi.fn().mockResolvedValue(null), set: (...a: unknown[]) => redisSet(...a) },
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

const reply = (text: string) => ({
  response: { text: () => text, usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0 } },
});
const input = {
  storeId: 's1',
  text: 'Gold ring',
  from: 'en' as const,
  to: 'ar' as const,
  kind: 'product-name' as const,
};

describe('AIService.translate empty reply', () => {
  beforeEach(() => {
    generate.mockReset();
    redisSet.mockClear();
  });

  it('an empty reply throws AI_EMPTY_RESPONSE and is not cached', async () => {
    generate.mockResolvedValue(reply('   '));
    await expect(AIService.translate(input)).rejects.toMatchObject({ code: 'AI_EMPTY_RESPONSE' });
    expect(redisSet).not.toHaveBeenCalled();
  });

  it('a real reply is returned and cached', async () => {
    generate.mockResolvedValue(reply('خاتم ذهب'));
    await expect(AIService.translate(input)).resolves.toEqual({
      translation: 'خاتم ذهب',
      cached: false,
    });
    expect(redisSet).toHaveBeenCalledTimes(1);
  });
});
