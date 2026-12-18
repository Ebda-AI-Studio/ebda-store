/** Register 2026-12-15 (verifier-d): the Arabic receipt printed «Size 7» in English. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ebda/database', () => ({ withStore: async () => null, prisma: {} }));
vi.mock('@api/lib/repo-factory', async () =>
  (await import('./helpers/invoice-repo-mock')).repoFactoryMock()
);

import { variantLabel } from '@api/services/invoice.service';

describe('invoice variantLabel', () => {
  it('Arabic document writes «Size 7» as «مقاس 7» when only the English title was saved', () => {
    expect(variantLabel({ variantName: 'Size 7', variantNameAr: null }, true)).toBe('مقاس 7');
  });
  it('the saved Arabic title wins, and English stays English', () => {
    expect(variantLabel({ variantName: 'Size 7', variantNameAr: 'المقاس: مقاس 7' }, true)).toBe(
      'المقاس: مقاس 7'
    );
    expect(variantLabel({ variantName: 'Size 7', variantNameAr: 'مقاس 7' }, false)).toBe('Size 7');
    expect(variantLabel({}, true)).toBe('');
  });
});
