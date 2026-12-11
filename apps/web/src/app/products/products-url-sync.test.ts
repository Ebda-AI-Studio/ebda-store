import { describe, expect, it } from 'vitest';
import { filterUrlSync, replaceFilterUrl } from './products-url-sync';

const base = 'https://shop.example/ar/products';
describe('filterUrlSync (STORE-QA-50)', () => {
  it('writes category, tag and sort into the query string', () => {
    expect(filterUrlSync(base, { category: 'rings', tag: 'new', sort: 'price-asc' })).toBe(
      '/ar/products?category=rings&tag=new&sort=price-asc'
    );
  });
  it('keeps every other param and the hash, removes cleared filters, and treats sort=default as none', () => {
    expect(
      filterUrlSync(`${base}?page=3&category=rings&utm_source=x#grid`, {
        category: '',
        tag: '',
        sort: 'default',
      })
    ).toBe('/ar/products?page=3&utm_source=x#grid');
  });
  it('returns null when the address bar already matches (no needless replaceState)', () => {
    expect(
      filterUrlSync(`${base}?category=rings`, { category: 'rings', tag: '', sort: 'default' })
    ).toBeNull();
    expect(filterUrlSync(base, { category: '', tag: '', sort: '' })).toBeNull();
  });
});

describe('replaceFilterUrl hands Next a state that is not its own (F5)', () => {
  it('drops the markers that make Next skip its router update, keeps our own keys', () => {
    const calls: Array<[unknown, string, string]> = [];
    const history = {
      state: { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['x'], ebdaKeep: 1 },
      replaceState: (s: unknown, _u: string, url: string) => void calls.push([s, _u, url]),
    };
    replaceFilterUrl(history as unknown as History, '/products?sort=price');
    expect(calls).toEqual([[{ ebdaKeep: 1 }, '', '/products?sort=price']]);
  });
  it('an empty history state is fine', () => {
    const calls: unknown[][] = [];
    replaceFilterUrl(
      { state: null, replaceState: (...a: unknown[]) => void calls.push(a) } as unknown as History,
      '/products'
    );
    expect(calls).toEqual([[{}, '', '/products']]);
  });
});
