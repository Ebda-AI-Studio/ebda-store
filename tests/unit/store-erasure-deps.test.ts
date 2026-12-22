import { describe, it, expect, vi } from 'vitest';

const { scrub, purge } = vi.hoisted(() => ({
  scrub: vi.fn(async () => ({ erased: 1 })),
  purge: vi.fn(async () => 1),
}));
vi.mock('@api/services/billing/payments-erasure', () => ({ paymentsErasurePort: { scrub } }));
vi.mock('@api/lib/search/purge-store-vectors', () => ({ purgeStoreVectors: purge }));
// the other steps' modules open clients on import; this file runs none of them
vi.mock('@api/lib/store-backend', () => ({ storeDo: vi.fn() }));
vi.mock('@api/lib/tax-change-purge', () => ({ purgeTaxChangeRecords: vi.fn() }));
vi.mock('@api/lib/store-media-purge', () => ({ purgeStoreMedia: vi.fn(), purgeStoreCi: vi.fn() }));

import { storeErasureDeps } from '@api/lib/store-erasure-deps';

// Closing an account erases no store (Ruling ACCOUNT-CLOSE-2), so the store deletion is the only path left that reaches the
// platform payer fields and the product vectors: these two must stay wired, each to the deleted store alone.
describe('store deletion reaches what account closing no longer does', () => {
  const deps = storeErasureDeps('store-a', { ownerUserId: 'owner', wasOnDo: false });

  it('scrubs the platform payer fields of that store only', async () => {
    await deps.erasePayments!('store-a', 'req-1');
    expect(scrub.mock.calls).toEqual([[['store-a'], 'req-1']]);
  });

  it('purges the product vectors of that store only', async () => {
    await deps.purgeVectors!('store-a');
    expect(purge.mock.calls).toEqual([['store-a']]);
  });
});
