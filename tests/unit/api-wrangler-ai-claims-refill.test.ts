import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { claimsRefillMode } from '../../apps/api/src/services/ai-claims-refill.service';

// Row 3572 (TRUE-FACTS-1): the claims clean-up must run in DRY mode in production (counts only, nothing written) until Ahmad has seen the
// counts. "on" is his call and a separate PR; this guard makes a silent flip to "on" (or removal of the var) fail CI.
it('the API wrangler config sets AI_CLAIMS_REFILL="dry": counts only, never "on" without his decision', () => {
  const src = readFileSync('apps/api/wrangler.jsonc', 'utf8');
  const m = src.match(/^\s*"AI_CLAIMS_REFILL":\s*"([^"]*)"/m);
  expect(m?.[1]).toBe('dry');
  expect(claimsRefillMode({ AI_CLAIMS_REFILL: m?.[1] })).toBe('dry');
});
