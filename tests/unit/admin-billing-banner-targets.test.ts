/** Row 3792: the billing banner's links are 44 px to tap, by an unseen hit area that stays inside the banner. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync('apps/admin/src/components/billing/BillingStatusBanner.tsx', 'utf8');

describe('billing banner links', () => {
  it('both links carry the hit area and no taller box', () => {
    const rule = src.match(/const BANNER_LINK =\s*"([^"]+)"/)?.[1] ?? '';
    expect(rule).toContain('before:-inset-y-3');
    expect(rule).toContain('relative');
    expect(src).toContain('px-4 py-3 text-sm');
    expect(rule).not.toContain('min-h-');
    expect(src.match(/className=\{BANNER_LINK\}/g)).toHaveLength(2);
  });
});
