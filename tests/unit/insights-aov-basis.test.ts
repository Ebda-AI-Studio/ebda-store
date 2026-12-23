/**
 * Analytics and Insights can show different average order values: Insights counts paid orders of the last
 * 30 days only, Analytics every counted order of the chosen range. The Insights tile must say its basis.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ADMIN = join(__dirname, '../../apps/admin/src');
const page = readFileSync(join(ADMIN, 'app/stores/[id]/insights/dashboard/page.tsx'), 'utf8');
const basis = (locale: 'en' | 'ar'): string | undefined =>
  JSON.parse(readFileSync(join(ADMIN, `i18n/messages/${locale}.json`), 'utf8')).insights.dashboard
    .aovBasis;

describe('insights average order value tile', () => {
  it('says which orders and which days it counts', () => {
    expect(page).toContain("t('aovBasis')");
    expect(basis('en')).toBe('Paid orders, last 30 days, minus refunds');
    expect(basis('ar')).toContain('30');
  });
});
