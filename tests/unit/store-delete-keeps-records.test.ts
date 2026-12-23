/**
 * The steps that follow a store deletion keep the store's private records: transfer pictures, refund screenshots, tax papers,
 * expense receipts, import files and failed mails and texts. Runs the production step list (`storeErasureDeps`) on an in-memory
 * private bucket. The pending tax-change file (`lib/tax-change-purge.ts`) and the purge inside `StoreService.delete` are not
 * covered here.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  objects: new Set<string>(),
  lrem: vi.fn(async () => 1),
}));

vi.mock('@api/cf/bindings', async importOriginal => {
  const bucket = (keys: Set<string>) => ({
    list: async ({ prefix = '' }: { prefix?: string } = {}) => ({
      objects: [...keys].filter(k => k.startsWith(prefix)).map(key => ({ key })),
      truncated: false,
    }),
    delete: async (k: string | string[]) => [k].flat().forEach(key => keys.delete(key)),
    head: async (k: string) => (keys.has(k) ? { key: k } : null),
    get: async () => null,
    put: async () => undefined,
  });
  return {
    ...(await importOriginal<object>()),
    cfBindings: () => ({ STORE_BACKUPS: bucket(h.objects), MEDIA_BUCKET: bucket(new Set()) }),
  };
});
vi.mock('@api/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    getClient: () => ({
      lrange: async () => [JSON.stringify({ storeId: 's1', options: { to: 'a@b.co' } })],
      lrem: h.lrem,
    }),
  },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('@ebda/database', () => ({ prisma: {}, withStore: async () => null }));

import { anonymiseDeletedStore } from '@api/lib/store-delete-post-commit';
import { storeErasureDeps } from '@api/lib/store-erasure-deps';

const files = {
  'a transfer picture': 'stores/s1/instapay/transfer.jpg',
  'a refund screenshot': 'stores/s1/refunds/proof.jpg',
  'a tax paper': 'stores/s1/tax-documents/card.pdf',
  'an expense receipt': 'stores/s1/receipts/bill.jpg',
  'an import file': 'stores/s1/imports/products.csv',
};

async function runSteps(): Promise<void> {
  for (const key of Object.values(files)) h.objects.add(key);
  // other steps have no database here and fail; each step is isolated, so every deletion step still runs
  await anonymiseDeletedStore(
    's1',
    storeErasureDeps('s1', { ownerUserId: 'u1', wasOnDo: false })
  ).catch(() => undefined);
}

describe('a deleted store keeps its private records', () => {
  it.each(Object.entries(files))('keeps %s', async (_name, key) => {
    await runSteps();
    expect(h.objects.has(key)).toBe(true);
  });

  it('keeps its failed mails and texts', async () => {
    await runSteps();
    expect(h.lrem).not.toHaveBeenCalled();
  });
});
