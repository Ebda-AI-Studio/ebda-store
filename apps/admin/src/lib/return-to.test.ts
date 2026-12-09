import { describe, expect, it } from 'vitest';
import { returnToShowing } from './return-to';

const LIST = '/stores/s1/products';

describe('returnToShowing: the list opens where the saved product can be seen', () => {
  it('a draft goes back to the Draft view, not to an empty Active list', () => {
    expect(returnToShowing(LIST, 'draft')).toBe(`${LIST}?status=draft`);
    expect(returnToShowing(`${LIST}?q=ring&page=3`, 'draft')).toBe(`${LIST}?q=ring&status=draft`);
  });
  it('archived likewise', () => {
    expect(returnToShowing(LIST, 'archived')).toBe(`${LIST}?status=archived`);
  });
  it('a view that already shows it stays, and an active product leaves the view alone', () => {
    expect(returnToShowing(`${LIST}?status=draft`, 'draft')).toBe(`${LIST}?status=draft`);
    expect(returnToShowing(`${LIST}?status=all`, 'draft')).toBe(`${LIST}?status=all`);
    expect(returnToShowing(`${LIST}?status=archived`, 'draft')).toBe(`${LIST}?status=draft`);
    expect(returnToShowing(LIST, 'active')).toBe(LIST);
  });
  it('a return address that is not the products list is untouched', () => {
    expect(returnToShowing('/stores/s1/categories', 'draft')).toBe('/stores/s1/categories');
  });
});
