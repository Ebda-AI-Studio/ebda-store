import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedVisionAnswer, setVisionCacheKvForTests, visionCacheKey } from './vision-read-cache';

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
  model: '@cf/mistralai/mistral-small-3.1-24b-instruct',
  prompt: 'read this receipt',
  imageBase64: 'QUJD',
};

afterEach(() => setVisionCacheKvForTests(undefined));

describe('vision-read-cache', () => {
  it('keys on the store, the model, the prompt and the image, and nothing else', () => {
    const base = visionCacheKey(read);
    expect(visionCacheKey({ ...read })).toBe(base);
    expect(visionCacheKey({ ...read, storeId: 'store-2' })).not.toBe(base);
    expect(visionCacheKey({ ...read, model: 'another-vision-model' })).not.toBe(base);
    expect(visionCacheKey({ ...read, prompt: 'read this tax card' })).not.toBe(base);
    expect(visionCacheKey({ ...read, imageBase64: 'REVG' })).not.toBe(base);
  });

  it('reads the model once for the same image and reuses the answer', async () => {
    const kv = fakeKv();
    setVisionCacheKvForTests(kv);
    const call = vi.fn(async () => ({ amount: 1200, reference: '123456789012' }));

    const first = await cachedVisionAnswer(read, call);
    const second = await cachedVisionAnswer(read, call);

    expect(call).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(kv.put).toHaveBeenCalledTimes(1);
  });

  it('calls the model again for a different image of the same store', async () => {
    setVisionCacheKvForTests(fakeKv());
    const call = vi.fn(async () => ({ ok: true }));

    await cachedVisionAnswer(read, call);
    await cachedVisionAnswer({ ...read, imageBase64: 'REVG' }, call);

    expect(call).toHaveBeenCalledTimes(2);
  });

  it('caches nothing when the read fails, so the next attempt really calls the model', async () => {
    const kv = fakeKv();
    setVisionCacheKvForTests(kv);
    const call = vi.fn(async () => {
      throw new Error('AI_TIMEOUT');
    });

    await expect(cachedVisionAnswer(read, call)).rejects.toThrow('AI_TIMEOUT');
    await expect(cachedVisionAnswer(read, call)).rejects.toThrow('AI_TIMEOUT');

    expect(call).toHaveBeenCalledTimes(2);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('calls the model every time when there is no KV namespace (Node dev, tests)', async () => {
    setVisionCacheKvForTests(null);
    const call = vi.fn(async () => ({ ok: true }));

    await cachedVisionAnswer(read, call);
    await cachedVisionAnswer(read, call);

    expect(call).toHaveBeenCalledTimes(2);
  });

  it('treats an unreadable entry as a miss instead of failing the read', async () => {
    const kv = fakeKv();
    kv.store.set(visionCacheKey(read), 'not json');
    setVisionCacheKvForTests(kv);
    const call = vi.fn(async () => ({ ok: true }));

    await expect(cachedVisionAnswer(read, call)).resolves.toEqual({ ok: true });
    expect(call).toHaveBeenCalledTimes(1);
  });
});
