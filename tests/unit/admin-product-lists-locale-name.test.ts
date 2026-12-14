/**
 * Register 2026-11-30: the Arabic admin listed products by their ENGLISH name on /stock/inventory and
 * /analytics while /products showed the Arabic one. Every admin surface that lists a product renders it
 * through `productLabel(p, locale)` (nameAr in Arabic), and the API payloads feeding them carry `nameAr`.
 * Mutation: put `{p.name}` back in any listed file, or drop nameAr from the low-stock/dead-stock select, red.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (r: string) => readFileSync(join(ROOT, r), 'utf8');
const A = 'apps/admin/src/app/stores/[id]/';

const SURFACES = [
  `${A}stock/inventory/page.tsx`,
  `${A}stock/deadstock/page.tsx`,
  `${A}stock/reorder/rules/page.tsx`,
  `${A}stock/purchase-orders/new/page.tsx`,
  `${A}stock/adjustments/new/page.tsx`,
  `${A}analytics/_components/LowStockAlertsCard.tsx`,
];

describe('admin product lists use the locale-aware name', () => {
  for (const f of SURFACES) {
    it(f, () => {
      const src = read(f);
      expect(src).toContain("from '@/lib/product-label'");
      // no bare product name rendered as text / aria-label / option text
      expect(src).not.toMatch(/\{\s*(p|product|item\.product)\.name\s*\}/);
      expect(src).not.toMatch(/aria-label=\{p\.name\}/);
    });
  }
  it('the API payloads behind them carry nameAr', () => {
    expect(read('apps/api/src/routes/smart-layer.routes.ts')).toMatch(
      /product: \{ select: \{ id: true, name: true, nameAr: true, sku: true \} \},\n\s+\},\n\s+\/\/ Known values/
    );
    const an = read('apps/api/src/routes/analytics.routes.ts');
    expect(an).toMatch(/nameAr: true,\n\s+allowBackorder: true/);
    expect(an).toContain('nameAr: nameArById.get(p.id) ?? null');
  });
});
