// @vitest-environment jsdom
/**
 * #1404 follow-up (a): the page renderer builds its image shapes anew on every render, so a memoized
 * card that reads them redrew at each keystroke in the editor preview. The provider hands out one
 * object until a shape really changes.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => {
    throw new Error('no provider');
  },
}));

import { ImageShapesProvider, useImageShapes } from './image-shapes';

afterEach(cleanup);

describe('ImageShapesProvider', () => {
  it('a memoized card does not redraw when the page renders again with the same shapes', () => {
    let draws = 0;
    const Card = React.memo(function Card() {
      useImageShapes();
      draws += 1;
      return null;
    });
    const Page = ({ product }: { product: '' | 'aspect-square' }) => (
      // a NEW object on every render, as PageRenderer builds it
      <ImageShapesProvider value={{ product, category: '' }}>
        <Card />
      </ImageShapesProvider>
    );
    const { rerender } = render(<Page product="" />);
    rerender(<Page product="" />);
    rerender(<Page product="" />);
    expect(draws).toBe(1);
    rerender(<Page product="aspect-square" />);
    expect(draws).toBe(2);
  });

  it('with no provider and no store a card follows nothing, and the answer stays one object', () => {
    const seen: unknown[] = [];
    function Probe() {
      seen.push(useImageShapes());
      return null;
    }
    const { rerender } = render(<Probe />);
    rerender(<Probe />);
    expect(seen[0]).toEqual({ product: '', category: '' });
    expect(seen[1]).toBe(seen[0]);
  });
});
