/**
 * Every Store assistant tool agrees with the capability registry (plan 4 B6 step 1 "registry parity"): its capability is live, its policy is not
 * looser than the registry's, its undo class is not softer, no forbidden capability has a tool, a write tool has preview + apply, a reversible one
 * has an inverse, and no tool takes a store id from the model.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  checkAdapterContract,
  selectTools,
  type SmartLayerAdapter,
} from '@ebda/shared/smart-layer';

vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

import { changeTools } from '@api/smart-layer/tools/change-tools';
import { readTools } from '@api/smart-layer/tools/read.tools';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry();
const registry = storeRegistry();
const tools = [
  ...readTools({
    helpSearch: async () => [],
    registry,
    assistantCapability: 'ai.merchant-assistant',
  }),
  ...changeTools(),
];

describe('assistant tools vs the capability registry', () => {
  it('the engine adapter contract has no problem', () => {
    const problems = checkAdapterContract({
      registry: () => registry,
      tools: () => tools,
    } as unknown as SmartLayerAdapter);
    expect(problems).toEqual([]);
  });

  it('every reversible or compensating write tool declares an inverse', () => {
    const wrong = changeTools()
      .filter(t => (t.undo === 'reversible' || t.undo === 'compensating') && !t.inverse)
      .map(t => t.name);
    expect(wrong).toEqual([]);
  });

  it('no tool argument carries a store id (the store comes from the session, never the model)', () => {
    const bad = tools.filter(t => /store_?id/i.test(JSON.stringify(t.jsonSchema))).map(t => t.name);
    expect(bad).toEqual([]);
  });

  it('a write tool is backed by a capability the registry marks preview or confirm', () => {
    const bad = changeTools()
      .filter(t => t.preview) // a free read tool belongs on a free capability; only a WRITE tool must sit on a preview or confirm one
      .filter(t =>
        ['free', 'forbidden'].includes(registry.caps.get(t.capabilityId)?.policy ?? 'forbidden')
      )
      .map(t => t.name);
    expect(bad).toEqual([]);
  });
});

describe('answer-only stores get the real shipping rates tool (live 2026-12-02, Amelia)', () => {
  const offered = (q: string, mode: 'answer-only' | 'suggest' | 'act') =>
    selectTools(q, tools, registry, { mode, untrustedInContext: false }).map(t => t.name);

  it('delivery_rates is a free read tool on a live capability, so the answer-only mode keeps it', () => {
    const t = tools.find(x => x.name === 'delivery_rates');
    expect(t?.policy).toBe('free');
    expect(registry.caps.get(t!.capabilityId)).toMatchObject({ status: 'live', policy: 'free' });
  });

  it.each([
    'إزاي أغيّر سعر الشحن؟',
    'سعر الشحن كام؟',
    'رسوم التوصيل للقاهرة كام؟',
    'How do I change my shipping price?',
    'How much is shipping to Cairo?',
  ])('a shipping price question offers delivery_rates in answer-only mode: %s', q => {
    expect(offered(q, 'answer-only')).toContain('delivery_rates');
  });

  it('the editable rates tool is NOT offered in answer-only (so the read tool is the only way to a price there)', () => {
    expect(offered('How do I change my shipping price?', 'answer-only')).not.toContain(
      'shipping_rate_set'
    );
  });
});
