import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import {
  documentedPremiumBudgetSettings,
  findMissing,
  isEnvDocumented,
  loadAllowlist,
} from '../../scripts/ci/env-docs-check.mjs';

describe('docs/ENVIRONMENT.md parity', () => {
  it('documents every env name the code reads (or allowlists it with a reason)', () => {
    const missing = findMissing() as { name: string; files: string[] }[];
    expect(
      missing.map(m => `${m.name} (${m.files[0]})`),
      'document these names in their registered docs (or add a valid exception where permitted)'
    ).toEqual([]);
  });

  it('every allowlist entry carries a reason', () => {
    const allow = loadAllowlist() as Record<string, string>;
    for (const [name, reason] of Object.entries(allow)) {
      expect(reason.trim().length, name).toBeGreaterThan(10);
    }
  });
});

describe('standalone premium budget settings documentation', () => {
  const names = [
    'STORE_PREMIUM_AI_BUDGET_MODE',
    'STORE_PREMIUM_AI_PLATFORM_DAILY_MILLI_NEURONS',
    'STORE_PREMIUM_AI_STORE_DAILY_MILLI_NEURONS',
  ];
  const doc = readFileSync(
    new URL('../../docs/store-premium-ai-settings.md', import.meta.url),
    'utf8'
  );

  it('documents exactly the three registered settings', () => {
    expect([...documentedPremiumBudgetSettings(doc)].sort()).toEqual(names);
  });

  it.each(names)('requires a real description for %s even if otherwise exempt', name => {
    const incomplete = doc
      .split('\n')
      .filter(line => !line.startsWith(`- \`${name}\`:`))
      .join('\n');
    const bareMention = documentedPremiumBudgetSettings(
      `${incomplete}\n\`${name}\`\n- \`${name}\`: TBD`
    );
    expect(isEnvDocumented(name, new Set([name]), { [name]: 'Test exemption' }, bareMention)).toBe(
      false
    );
  });

  it('does not register unrelated settings mentioned in the sidecar', () => {
    const name = 'UNRELATED_SETTING';
    const unexpected = documentedPremiumBudgetSettings(
      `- \`${name}\`: This is an unrelated public description.`
    );
    expect(isEnvDocumented(name, new Set(), {}, unexpected)).toBe(false);
    expect(isEnvDocumented(name, new Set([name]), {}, unexpected)).toBe(true);
  });
});
