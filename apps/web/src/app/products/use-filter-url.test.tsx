// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useFilterUrl } from './products-url-sync';

afterEach(cleanup);

describe('useFilterUrl (R4)', () => {
  it('leaves the first address and the router markers alone, writes from the first change on', () => {
    const markers = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['x'] };
    window.history.replaceState(markers, '', '/ar/products?sort=default&q=a%20b');
    const view = renderHook(p => useFilterUrl(p), {
      initialProps: { category: '', tag: '', sort: 'default' },
    });
    expect(window.location.search).toBe('?sort=default&q=a%20b');
    expect(window.history.state).toEqual(markers);
    view.rerender({ category: 'rings', tag: '', sort: 'default' });
    expect(window.location.search).toBe('?q=a+b&category=rings');
    // back to what the page started with is a change too
    view.rerender({ category: '', tag: '', sort: 'default' });
    expect(window.location.search).toBe('?q=a+b');
  });
});
