/**
 * The tax-document pre-check (VAT change request, self-service A10) behind the vision cache.
 *
 * Two things are pinned here, and the second is the one that matters: this reader is an ADVISORY pre-check whose contract
 * is `null` when the AI is unavailable (the change then goes to the reviewer un-checked), so the AI gates added with the
 * cache must not turn a refusal into an exception - and a refused store must not be served from the cache either.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const assertAiQuota = vi.hoisted(() => vi.fn(async () => ({ release: async () => undefined })));
const recordUsage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota }));
vi.mock('@api/services/ai.service', () => ({ recordUsage }));

import { readTaxDocument } from '@api/lib/ai/tax-document-reader';
import { clearCfBindings, setCfBindings } from '@api/cf/bindings';

afterEach(() => clearCfBindings());

const ANSWER = {
  taxRegistrationNumber: '123-456-789',
  legalName: 'شركة ابدأ',
  looksEdited: false,
  confidence: 0.9,
};
const img = Buffer.from('not-really-a-png');

function kv() {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
    list: async () => ({ keys: [], list_complete: true }),
  };
}

const bind = (run: ReturnType<typeof vi.fn>, cache: unknown) =>
  setCfBindings({ AI: { run }, KV_CACHE: cache } as never);

describe('the tax-document pre-check behind the vision cache', () => {
  it('reads the model once for the same document and returns the same extraction', async () => {
    const run = vi.fn().mockResolvedValue({ response: JSON.stringify(ANSWER) });
    bind(run, kv());

    const first = await readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' });
    const second = await readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' });

    expect(run).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ taxRegistrationNumber: '123-456-789' });
  });

  it('answers null, not an exception, when the gate refuses - and serves nothing from the cache', async () => {
    const run = vi.fn().mockResolvedValue({ response: JSON.stringify(ANSWER) });
    bind(run, kv());
    await readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' }); // now cached

    // the merchant switched AI off (or the plan lapsed, or the store is suspended, or the day's cap is spent)
    assertAiQuota.mockRejectedValueOnce(
      Object.assign(new Error('AI_DISABLED'), { code: 'AI_DISABLED' })
    );
    await expect(
      readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' })
    ).resolves.toBeNull();
    // the change still goes to the reviewer un-checked, and the refused read reached neither the cache nor the model
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not cache a document it could not read', async () => {
    const run = vi.fn().mockResolvedValue({
      response: JSON.stringify({
        taxRegistrationNumber: null,
        legalName: null,
        looksEdited: false,
        confidence: 0,
      }),
    });
    bind(run, kv());

    const first = await readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' });
    const second = await readTaxDocument({ storeId: 's1', image: img, mimeType: 'image/png' });

    expect(first).toMatchObject({ taxRegistrationNumber: null, legalName: null });
    expect(run).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
  });
});
