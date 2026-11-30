import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Regression for #1577: `AiFieldBadge` (AI provenance chip + "Switch to AI"
 * hand-back) rendered beside every AI-writable field EXCEPT the English
 * `name` and `description` — even though both are bidirectional
 * AI_AUTOFILL_FIELDS entries (`packages/shared/src/types/ai-autofill.ts`)
 * that the autopilot can silently overwrite from the Arabic sibling. A
 * merchant who hand-edited the English name had no visible sign it was
 * AI-owned and no hand-back control, unlike every other AI-writable field on
 * the same form.
 *
 * Asserts on source text (this page has no test-friendly render harness —
 * see ai-field-badge coverage pattern used for `checkout-error-code-coverage`)
 * rather than rendering: it proves the badge markup exists for `name` and
 * `description`, not that it paints correctly — that is a visual/manual
 * concern, this is "was the sibling-field fix forgotten again".
 */
const source = readFileSync(join(__dirname, '../page.tsx'), 'utf-8');

describe('EditProductPage AiFieldBadge coverage (#1577)', () => {
  // B7: the page renders each badge through its `aiBadge(field, resettable)` helper (one per bilingual side).
  const badgedFields = [
    ...source.matchAll(/<AiFieldBadge\s+field="([a-zA-Z]+)"/g),
    ...source.matchAll(/aiBadge\('([a-zA-Z]+)',\s*(?:true|false)\)/g),
  ].map(m => m[1]);

  it('shows the AI provenance badge for the English name field', () => {
    expect(badgedFields).toContain('name');
  });

  it('shows the AI provenance badge for the English description field', () => {
    expect(badgedFields).toContain('description');
  });

  it('still shows the badge for every previously-covered AI field', () => {
    for (const field of ['nameAr', 'descriptionAr', 'excerpt', 'excerptAr']) {
      expect(badgedFields).toContain(field);
    }
  });

  it('shows the AI provenance badge (with the hand-back control) for the search words field', () => {
    // Search program P1: searchTerms is an AI_AUTOFILL_FIELDS entry the autopilot fills.
    expect(badgedFields).toContain('searchTerms');
    expect(source).toMatch(/aiBadge\('searchTerms',\s*true\)/);
    // `true` means resettable: the helper hands the badge the ids and the hand-back callback.
    expect(source).toMatch(
      /<AiFieldBadge[\s\S]*?resettable \? \{ storeId, productId: product\?\.id, onReset: handleAiReset \}/
    );
  });
});
