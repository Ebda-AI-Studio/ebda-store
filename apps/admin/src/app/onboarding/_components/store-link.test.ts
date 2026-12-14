import { describe, expect, it } from 'vitest';
import { suggestStoreLinks } from './store-link';

describe('suggestStoreLinks', () => {
  it('gives an Arabic store name a Latin address instead of an empty one', () => {
    const links = suggestStoreLinks('متجر منى');
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('keeps a Latin name as it was', () => {
    expect(suggestStoreLinks('My  Shop!')[0]).toBe('my-shop');
  });

  it('gives nothing for a name too short to make an address', () => {
    expect(suggestStoreLinks('a')).toEqual([]);
  });
});
