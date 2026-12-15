/** «Gold rates» is a Catalog tab for gold shops only (register FOUND 2026-12-15: a clothes shop saw it). */
import { describe, it, expect } from 'vitest';
import { HUBS, isHubTabVisible, type HubLabels } from '../hubs';
import { storeSellsGold } from '../../../hooks/useStoreHasGold';

const labels = new Proxy({} as HubLabels, { get: (_t, key) => String(key) });
const catalog = HUBS.find(h => h.key === 'catalog')!;
const tabs = catalog.buildTabs('s1', labels);
const goldTab = tabs.find(t => t.href === '/stores/s1/gold-rates')!;
const ctx = (hasGold?: boolean | null) => ({
  role: 'store_admin',
  featuresLoading: false,
  isEnabled: () => true,
  hasGold,
});

describe('Catalog tab strip: gold rates only for a gold shop', () => {
  it('the gold tab is flagged goldOnly and is the only one', () => {
    expect(goldTab.goldOnly).toBe(true);
    expect(tabs.filter(t => t.goldOnly)).toHaveLength(1);
  });
  it('hidden for a clothes shop, while unknown, and shown for a gold shop', () => {
    expect(isHubTabVisible(goldTab, ctx(false))).toBe(false);
    expect(isHubTabVisible(goldTab, ctx(null))).toBe(false);
    expect(isHubTabVisible(goldTab, ctx(undefined))).toBe(false);
    expect(isHubTabVisible(goldTab, ctx(true))).toBe(true);
  });
  it('every other catalog tab is unaffected', () => {
    for (const t of tabs.filter(x => !x.goldOnly))
      expect(isHubTabVisible(t, ctx(false))).toBe(true);
  });
  it('a store sells gold when the switch is on or a gold product exists', () => {
    expect(storeSellsGold({ settings: { enabled: false }, goldProductCount: 0 })).toBe(false);
    expect(storeSellsGold({ settings: { enabled: true }, goldProductCount: 0 })).toBe(true);
    expect(storeSellsGold({ settings: { enabled: false }, goldProductCount: 2 })).toBe(true);
    expect(storeSellsGold(null)).toBe(false);
  });
});
