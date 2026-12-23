/**
 * A mock of an '@/...' path written in tests/unit replaces nothing: that form is resolved by the importing app (vitest.shared.ts) and a
 * test outside an app has none, while the app's own import resolves to a real file. The test then runs the real module and
 * can pass or fail for the wrong reason. Name the file too (`../../apps/<app>/src/x`).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(__dirname);

/** Files that already had such a mock on 2026-12-22. This list only gets shorter. */
const BASELINE = [
  'admin-login-product-first-render.test.tsx',
  'admin-upgrade-gate-no-sold-plan.test.tsx',
  'page-documents-render.test.tsx',
  'pdp-airy-gallery.test.tsx',
  'pdp-sticky-parity.test.tsx',
  'price-format-parity.test.tsx',
  'review-page-sends-host-store.test.ts',
  'sizes-card-price.test.tsx',
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mocksThatReplaceNothing(source: string): string[] {
  const ids = [...source.matchAll(/vi\.(?:mock|doMock)\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  return ids.filter(id => {
    if (!id.startsWith('@/')) return false;
    const path = escape(id.slice(2));
    const twin = new RegExp(`(apps/[a-z-]+/src/|^@(web|admin|orders|api)/)${path}$`);
    return !ids.some(other => twin.test(other));
  });
}

describe('a mock in tests/unit names a real file', () => {
  const offenders = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(f => /\.test\.tsx?$/.test(f))
    .filter(f => mocksThatReplaceNothing(readFileSync(join(dir, f), 'utf8')).length > 0)
    .sort();

  it('no new file mocks only the "@/" form', () => {
    expect(offenders.filter(f => !BASELINE.includes(f))).toEqual([]);
  });

  it('a repaired file leaves the baseline', () => {
    expect(BASELINE.filter(f => !offenders.includes(f))).toEqual([]);
  });

  it('knows the two forms apart', () => {
    const at = "vi.mock('" + "@/lib/api', f);";
    expect(mocksThatReplaceNothing(at)).toEqual(['@/lib/api']);
    const both = at + "vi.mock('../../apps/web/src/lib/api', f);";
    expect(mocksThatReplaceNothing(both)).toEqual([]);
  });
});
