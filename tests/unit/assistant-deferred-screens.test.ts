/**
 * Register 3515 (c): `show_me_where` does not name the tax e-receipt screen while the store does not have the feature. The tools come from the
 * real adapter and the real registry, so a tool or capability name that does not exist fails here.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const flag = vi.hoisted(() => ({ isFeatureEnabled: vi.fn() }));
vi.mock('@api/services/feature.service', async importOriginal => {
  const real = await importOriginal<typeof import('@api/services/feature.service')>();
  return { ...real, featureService: flag };
});
vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn(), storeSmartLayer: vi.fn() }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));

import { NOT_COVERED_REPLY, type TurnCtx } from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { HIDDEN_SCREENS } from '@api/smart-layer/deferred-screens';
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

// The answer itself, as the merchant reads it (live round 2026-12-22: "e-receipts live on the Invoices & credit notes screen").
const answer = async (text: string, locale: 'ar' | 'en' = 'en'): Promise<string> => {
  const ai = {
    run: async () => ({ choices: [{ message: { role: 'assistant', content: text } }] }),
  };
  const tools = { plans: async () => [] };
  const out = (await storeAdapter({ storeId: 's1', locale, ai, tools: tools as never }).ai.run(
    'm',
    {
      messages: [{ role: 'user', content: 'q' }],
    }
  )) as { choices: Array<{ message: { content: string } }> };
  return out.choices[0]!.message.content;
};

describe('an answer never names or links a screen this shop does not have', () => {
  beforeEach(() => {
    flag.isFeatureEnabled.mockReset();
    flag.isFeatureEnabled.mockResolvedValue(false);
  });
  const kept = 'Invoices are issued automatically.';

  it.each([
    [
      'en',
      'E-receipts live on the Invoices & credit notes screen [[cap:finance.invoices-fiscal]].',
    ],
    ['en', 'Open [[cap:order.eta-receipts]] to see them.'],
    ['en', 'Balances are on the [[cap:marketing.wallet]] screen.'],
    // the pointer is removed and the sentence must not be left as "…, per."
    ['en', 'It is in Arabic or English, per [[help:eta-e-receipts]].'],
    ['en', 'It is in Arabic or English, per [[cap:no.such-screen]].'],
    ['ar', 'الإيصالات الإلكترونية موجودة في شاشة الفواتير.'],
  ] as const)('%s: drops "%s"', async (locale, sentence) => {
    const first = locale === 'en' ? kept : 'الفواتير بتطلع لوحدها.';
    expect((await answer(`${first} ${sentence}`, locale)).trim()).toBe(first);
  });

  it('says it has no information when the whole answer was about such a screen, never "could not finish"', async () => {
    // each shop is answered in its own language: an English sentence to an Arabic shop is refused before this rule is reached
    for (const [locale, sentence] of [
      ['ar', 'افتح [[cap:order.eta-receipts]] عشان تشوفها.'],
      ['en', 'Open [[cap:order.eta-receipts]] to see them.'],
    ] as const)
      expect(await answer(sentence, locale)).toBe(NOT_COVERED_REPLY[locale]);
  });

  it('keeps the plain fact that it is not sent, and keeps everything for a shop that has it', async () => {
    const no = `${kept} Ebda Store does not send e-receipts, and there is no screen for them.`;
    expect(await answer(no)).toBe(no);
    flag.isFeatureEnabled.mockResolvedValue(true);
    const yes = `${kept} E-receipts are on the tax settings screen.`;
    expect(await answer(yes)).toBe(yes);
  });

  // the guard for the class: a tab the admin hides by feature or for gold shops must be in the assistant's list too
  it('knows every tab the admin hides from a shop', () => {
    const hubs = readFileSync('apps/admin/src/components/admin-layout/hubs.ts', 'utf8');
    const hidden = [...hubs.matchAll(/\$\{storeId\}(\/[\w/-]+)`, (?:featureKey|goldOnly)/g)].map(
      x => `/stores/[id]${x[1]}`
    );
    expect(hidden.length).toBeGreaterThan(1);
    expect(HIDDEN_SCREENS.map(h => h.screen)).toEqual(expect.arrayContaining(hidden));
  });
});
