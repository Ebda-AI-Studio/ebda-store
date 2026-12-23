// Row 816 (brief B7.5, X13): the English admin must not show Arabic script in a placeholder on the quick-create product form.
import { describe, it, expect } from 'vitest';
import en from '../../../../../i18n/messages/en.json';

const ARABIC = /[\u0600-\u06FF]/;

describe('products.new English placeholders', () => {
  const fields = (en as unknown as { products: { new: { fields: Record<string, string> } } })
    .products.new.fields;
  it.each([
    'namePlaceholder',
    'nameArPlaceholder',
    'descriptionPlaceholder',
    'descriptionArPlaceholder',
  ])('%s has no Arabic script', key => {
    expect(fields[key]).toBeTruthy();
    expect(fields[key]).not.toMatch(ARABIC);
  });
});
