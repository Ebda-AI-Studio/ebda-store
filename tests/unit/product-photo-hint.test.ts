/**
 * The product form states ONE photo size, taken from IMAGE_STANDARDS.productPrimary, and promises nothing the upload
 * does not do. It used to show "1000×1000 (square)" and "600 × 800" together and said "we auto-compress".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import {
  IMAGE_STANDARDS,
  productPhotoHintValues,
} from '../../packages/shared/src/types/image-standards';

const root = join(__dirname, '../..');
const messages = (l: 'ar' | 'en') =>
  JSON.parse(readFileSync(join(root, `apps/admin/src/i18n/messages/${l}.json`), 'utf8')) as {
    products: Record<string, { fields: { mediaSizeHint: string } }>;
  };
const page = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('product photo hint', () => {
  it('the standard is 1200 x 1500, upright 4:5, JPG or WebP, best under 300 KB, up to 10 MB', () => {
    expect(IMAGE_STANDARDS.productPrimary).toMatchObject({
      width: 1200,
      height: 1500,
      aspect: '4:5',
      bestUnderKb: 300,
      maxMb: 10,
    });
    expect(IMAGE_STANDARDS.productPrimary.formats).toEqual(['JPEG', 'WebP']);
  });

  it.each(['en', 'ar'] as const)(
    '%s: both forms say it once, from the standard, no compression promise',
    l => {
      for (const form of ['new', 'edit'] as const) {
        const raw = messages(l).products[form].fields.mediaSizeHint;
        const text = new IntlMessageFormat(raw, l).format(productPhotoHintValues()) as string;
        for (const part of ['1200', '1500', '4:5', '300', '10']) expect(text).toContain(part);
        expect(text).not.toMatch(/1000|600|800|compress|ضغط|ضغطها/);
        expect(raw).toContain('{width}');

        // width first in Arabic too: without the left-to-right isolate the line shows "1500 × 1200"
        if (l === 'ar') expect(text).toContain('⁦1200 × 1500⁩');
      }
    }
  );

  it.each([
    ['ar', 'الصور الأخف بتفتح أسرع على الموبايل.'],
    ['en', 'Lighter images load faster on phones.'],
  ] as const)('%s: both photo hint messages explain why lighter images help', (locale, advice) => {
    for (const form of ['new', 'edit'] as const) {
      const raw = messages(locale).products[form].fields.mediaSizeHint;
      const text = new IntlMessageFormat(raw, locale).format(productPhotoHintValues());
      expect(text).toContain(advice);
    }
  });

  it('both forms show the advice with the one standard size line', () => {
    for (const rel of [
      'apps/admin/src/app/stores/[id]/products/new/page.tsx',
      'apps/admin/src/app/stores/[id]/products/[productId]/edit/page.tsx',
    ]) {
      const src = page(rel);
      expect(src).toMatch(/mediaSizeHint', productPhotoHintValues\(\)/);
      expect(src).not.toContain("recommendedSizeTextForTemplate('productPrimary'");
      expect(src).not.toMatch(/recommendedSizeHint=\{recommendedSizeTextForTemplate/);
    }
  });
});
