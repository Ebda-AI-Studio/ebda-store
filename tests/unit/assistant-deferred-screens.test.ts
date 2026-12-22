/**
 * Register 3515 (c): `show_me_where` does not name the tax e-receipt screen while the store does not have the feature. The tools come from the
 * real adapter and the real registry, so a tool or capability name that does not exist fails here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const flag = vi.hoisted(() => ({ isFeatureEnabled: vi.fn() }));
vi.mock('@api/services/feature.service', async importOriginal => {
  const real = await importOriginal<typeof import('@api/services/feature.service')>();
  return { ...real, featureService: flag };
});
vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn(), storeSmartLayer: vi.fn() }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));

import type { TurnCtx } from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry();

const ctx = { storeId: 's1', locale: 'en' } as TurnCtx;
const E_RECEIPTS = 'order.eta-receipts';

const showMeWhere = async (query: string): Promise<string[]> => {
  const tool = storeAdapter({ storeId: 's1', ai: { run: async () => ({}) } })
    .tools()
    .find(t => t.name === 'show_me_where');
  const found = (await tool!.read!(ctx, { query } as never)) as Array<{ capabilityId: string }>;
  return found.map(s => s.capabilityId);
};

describe('show_me_where and deferred screens', () => {
  const query = storeRegistry().caps.get(E_RECEIPTS)!.title.en;
  // braces: a function returned from beforeEach is run as cleanup, which called the mock after each test
  beforeEach(() => {
    flag.isFeatureEnabled.mockReset();
  });

  it('leaves the e-receipt screen out, and still gives a full list, without eta_ereceipt', async () => {
    flag.isFeatureEnabled.mockResolvedValue(false);
    const found = await showMeWhere(query);
    expect(found).not.toContain(E_RECEIPTS);
    expect(found).toHaveLength(3);
    expect(flag.isFeatureEnabled).toHaveBeenCalledWith('s1', 'eta_ereceipt');
  });

  it('names it for a store that has the feature', async () => {
    flag.isFeatureEnabled.mockResolvedValue(true);
    expect(await showMeWhere(query)).toContain(E_RECEIPTS);
  });

  it('keeps it hidden when the flag cannot be read', async () => {
    flag.isFeatureEnabled.mockRejectedValue(new Error('down'));
    expect(await showMeWhere(query)).not.toContain(E_RECEIPTS);
  });
});
