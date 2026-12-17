// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIELD_CLASSES, narrowField } from '@/components/ui/tokens';

const toast = vi.hoisted(() => ({ success: () => undefined, error: () => undefined }));
const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('@/lib/api', () => api);
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => {
  const t = (k: string) => k;
  return { useT: () => t };
});
vi.mock('@ebda/ui', async original => ({
  ...(await original<Record<string, unknown>>()),
  useToast: () => toast,
}));

import { AreaRateEditor } from '../AreaRateEditor';

/**
 * Register 3416 (finding 17): the «apply fee to all areas» boxes were stacked over the full width. FIELD_CLASSES carries
 * `w-full`; a later `w-24` loses to it in the generated CSS, so the row never sat on one line. These tests render the
 * editor and read the classes of the boxes the merchant actually sees (review #1524 finding 6: not the source text).
 */
const NARROW = /(^|\s)w-(20|24|28)(\s|$)/;
const rate = {
  id: 'r1',
  country: 'Egypt',
  countryAr: 'مصر',
  governorate: 'Cairo',
  governorateAr: 'القاهرة',
  area: 'Maadi',
  areaAr: 'المعادي',
  deliveryFee: 3000,
  freeShippingThreshold: null,
  isActive: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.apiGet.mockImplementation(async (url: string) =>
    url.endsWith('/area-rates')
      ? { data: { rates: [rate] }, error: null }
      : { data: { store: { settings: {} } }, error: null }
  );
});
afterEach(cleanup);

describe('delivery fee boxes keep their narrow width', () => {
  it('the base field class is full width, which is why a trailing w-24 cannot work', () => {
    expect(FIELD_CLASSES).toContain('w-full');
  });

  it('the narrow variant swaps the width instead of adding a second one', () => {
    const narrow = narrowField(FIELD_CLASSES, 'w-24');
    expect(narrow).toContain('w-24');
    expect(narrow).not.toContain('w-full');
  });

  it('the rendered editor shows several narrow fee boxes, and none of them also carries w-full', async () => {
    render(<AreaRateEditor storeId="s1" />);
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelectorAll('input').length).toBeGreaterThan(0));
    const inputs = Array.from(document.querySelectorAll('input'));
    const narrow = inputs.filter(i => NARROW.test(i.className));
    expect(narrow.length).toBeGreaterThanOrEqual(2); // the apply-to-all row: fee and free-over
    for (const i of narrow) expect(i.className).not.toMatch(/(^|\s)w-full(\s|$)/);
  });

  it('the add-location panel opens with its fee box narrow too, and no input anywhere carries w-full with a second width', async () => {
    render(<AreaRateEditor storeId="s1" />);
    await waitFor(() => expect(document.querySelectorAll('input').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByText('addCustomLocation'));
    const fee = document.querySelector('input[placeholder="0.00"]') as HTMLInputElement;
    expect(fee.className).toMatch(NARROW);
    // the pattern, not one class: w-full next to any other fixed width
    const twice = Array.from(document.querySelectorAll('input')).filter(
      i => /(^|\s)w-full(\s|$)/.test(i.className) && /(^|\s)w-\d+(\s|$)/.test(i.className)
    );
    expect(twice.map(i => i.className)).toEqual([]);
  });

  it('no field in the editor is written as FIELD_CLASSES followed by a width (the second width loses to w-full)', () => {
    const src = readFileSync(
      join(process.cwd(), 'apps/admin/src/app/stores/[id]/shipping/_components/AreaRateEditor.tsx'),
      'utf8'
    );
    expect(src.match(/\$\{FIELD_CLASSES\}[^`]*\bw-(\d+|auto|px)\b/g) ?? []).toEqual([]);
  });

  it('the first-run card boxes (nothing priced yet) are narrow too, with no w-full', async () => {
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/area-rates')
        ? { data: { rates: [] }, error: null }
        : { data: { store: { settings: {} } }, error: null }
    );
    render(<AreaRateEditor storeId="s1" />);
    await screen.findByText('firstRunSave');
    const labels = [
      screen.getByPlaceholderText('firstRunFeePlaceholder'),
      screen.getByPlaceholderText('firstRunFreeOverPlaceholder'),
      screen.getByLabelText('firstRunDaysMin'),
      screen.getByLabelText('firstRunDaysMax'),
    ];
    for (const box of labels) {
      expect(box.className).toMatch(NARROW);
      expect(box.className).not.toMatch(/(^|\s)w-full(\s|$)/);
    }
  });
});
