import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readVisionAnswer,
  setVisionCacheKvForTests,
  visionCacheKey,
  writeVisionAnswer,
} from './vision-read-cache';

/** The slice of KVNamespaceLike the cache touches, with the store exposed so a test can seed it. */
function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    list: vi.fn(async () => ({ keys: [], list_complete: true })),
  };
}

const read = {
  storeId: 'store-1',
  version: 'receipt-1',
  model: '@cf/mistralai/mistral-small-3.1-24b-instruct',
  prompt: 'read this receipt',
  imageBase64: 'QUJD',
};
/** What a reader stores: its own finished extraction, never the model's raw text. */
const extraction = {
  amountMinor: 125050,
  reference: '241026123456789',
  transferDate: '2026-10-26',
};

afterEach(() => setVisionCacheKvForTests(undefined));

describe('vision-read-cache', () => {
  it('keys on the store, the extraction version, the model, the prompt and the image, and nothing else', () => {
    const base = visionCacheKey(read);
    expect(visionCacheKey({ ...read })).toBe(base);
    expect(visionCacheKey({ ...read, storeId: 'store-2' })).not.toBe(base);
    // a deploy that changes the extraction shape or its normalisation bumps the version, so old objects stop being served
    expect(visionCacheKey({ ...read, version: 'receipt-2' })).not.toBe(base);
    expect(visionCacheKey({ ...read, model: 'another-vision-model' })).not.toBe(base);
    expect(visionCacheKey({ ...read, prompt: 'read this tax card' })).not.toBe(base);
    expect(visionCacheKey({ ...read, imageBase64: 'REVG' })).not.toBe(base);
  });

  it('returns what was stored for the same image and nothing for another', async () => {
    setVisionCacheKvForTests(fakeKv());
    await writeVisionAnswer(read, extraction);

    await expect(readVisionAnswer(read)).resolves.toEqual(extraction);
    await expect(readVisionAnswer({ ...read, imageBase64: 'REVG' })).resolves.toBeUndefined();
  });

  it('is a miss when there is no KV namespace (Node dev, tests)', async () => {
    setVisionCacheKvForTests(null);
    await writeVisionAnswer(read, extraction);
    await expect(readVisionAnswer(read)).resolves.toBeUndefined();
  });

  it('treats an unreadable entry as a miss instead of failing the read', async () => {
    const kv = fakeKv();
    kv.store.set(visionCacheKey(read), 'not json');
    setVisionCacheKvForTests(kv);
    await expect(readVisionAnswer(read)).resolves.toBeUndefined();
  });

  it('never throws when the namespace itself fails', async () => {
    setVisionCacheKvForTests({
      get: async () => {
        throw new Error('KV down');
      },
      put: async () => {
        throw new Error('KV down');
      },
      delete: async () => undefined,
      list: async () => ({ keys: [], list_complete: true }),
    });
    await expect(readVisionAnswer(read)).resolves.toBeUndefined();
    await expect(writeVisionAnswer(read, extraction)).resolves.toBeUndefined();
  });
});
