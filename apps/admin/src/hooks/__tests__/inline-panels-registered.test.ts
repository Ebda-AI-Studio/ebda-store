import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Every admin screen with an inline add/edit panel or a modal form that holds typed local state must register it
 * with the unsaved-changes guard (`useInlineFormGuard`). Behaviour is covered by useInlineFormGuard.test.tsx and
 * the categories page test; this fails when any of these screens drops the registration. A new inline form
 * belongs in this list.
 */
const PANELS = [
  'app/stores/[id]/categories/page.tsx',
  'app/stores/[id]/size-charts/page.tsx',
  'app/stores/[id]/finance/accounts/page.tsx',
  'app/stores/[id]/products/[productId]/edit/_components/ProductFaqSection.tsx',
  'app/stores/[id]/customer-groups/page.tsx',
  'app/stores/[id]/promotions/page.tsx',
  'app/stores/[id]/bundles/page.tsx',
  'app/stores/[id]/webhooks/page.tsx',
  'app/stores/[id]/stock/reorder/rules/page.tsx',
  'app/stores/[id]/affiliates/page.tsx',
  'app/stores/[id]/coupons/page.tsx',
  'app/stores/[id]/tax/page.tsx',
  'app/stores/[id]/abandoned-carts/page.tsx',
  'app/stores/[id]/notifications/page.tsx',
  'app/stores/[id]/tax/_components/TaxVerificationCard.tsx',
];

describe('inline add/edit panels are registered with the unsaved-changes guard', () => {
  for (const rel of PANELS) {
    it(rel, () => {
      const src = readFileSync(path.join(__dirname, '../..', rel), 'utf8');
      expect(src).toMatch(/useInlineFormGuard\(\s*\w+/);
    });
  }
});
