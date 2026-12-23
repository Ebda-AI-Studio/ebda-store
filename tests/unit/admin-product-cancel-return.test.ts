/** Row 3534 (finding 18): leaving a draft's form by Cancel must not open the Active list, where it is not. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const page = readFileSync(
  join(__dirname, '../../apps/admin/src/app/stores/[id]/products/[productId]/edit/page.tsx'),
  'utf8'
);

describe('product form: cancel', () => {
  it('returns to the view that shows the saved product', () => {
    const leave = page.slice(
      page.indexOf('const leavePage = async'),
      page.indexOf('moneyLocale =')
    );
    expect(leave).toContain('router.push(returnToShowing(returnTo, product?.status))');
  });
});
