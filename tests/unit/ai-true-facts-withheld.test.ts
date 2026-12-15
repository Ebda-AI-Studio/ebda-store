/**
 * TRUE-FACTS-1: an alt text the guard withheld is a skip (AiTextWithheld), not a failure; a field the guard
 * emptied is never written over an existing value (withoutEmpty).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const lookup = vi.fn();
vi.mock('dns', () => ({
  promises: { lookup: (...a: unknown[]) => lookup(...a) },
  default: { promises: { lookup: (...a: unknown[]) => lookup(...a) } },
}));
const mockGenerateContent = vi.fn();
vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel() {
      return { generateContent: (...a: unknown[]) => mockGenerateContent(...a) };
    }
  },
}));
const quota = vi.fn();
vi.mock('../../apps/api/src/lib/ai-quota', () => ({
  assertAiQuota: (...a: unknown[]) => quota(...a),
}));
vi.mock('../../apps/api/src/services/ai.service', () => ({ recordUsage: vi.fn() }));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateProductAltText } from '../../apps/api/src/lib/ai/product-alt-text-generator';
import { AiTextWithheld, withoutEmpty } from '../../apps/api/src/lib/ai/true-facts';

const respond = (text: string) => ({ response: { text: () => text } });
const img = { storeId: 's1', imageUrl: 'https://example.com/a.jpg', product: { name: 'T-Shirt' } };

beforeEach(() => {
  mockGenerateContent.mockReset();
  quota.mockReset();
  lookup.mockResolvedValue([{ address: '93.184.216.34' }]);
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'image/jpeg' }),
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  });
});

describe('alt text withheld', () => {
  it('a claim after the retry throws AiTextWithheld (a skip), not a plain Error', async () => {
    mockGenerateContent.mockResolvedValue(respond('Premium leather bag'));
    await expect(generateProductAltText(img, 'k', 'm')).rejects.toBeInstanceOf(AiTextWithheld);
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
  });
  it('over the quota: no retry, the text is withheld', async () => {
    mockGenerateContent.mockResolvedValue(respond('Premium leather bag'));
    quota.mockRejectedValue(new Error('cap'));
    await expect(generateProductAltText(img, 'k', 'm')).rejects.toBeInstanceOf(AiTextWithheld);
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });
  it('an empty reply stays a plain failure', async () => {
    mockGenerateContent.mockResolvedValue(respond(''));
    const e = await generateProductAltText(img, 'k', 'm').catch(x => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(AiTextWithheld);
  });
});

describe('withoutEmpty', () => {
  it('leaves an emptied field out of the write so it never overwrites a value', () => {
    expect(withoutEmpty({ en: 'Good', ar: '' })).toEqual({ en: 'Good' });
    expect(withoutEmpty({ en: '  ', ar: undefined })).toEqual({});
  });
});
