// @vitest-environment jsdom
/**
 * Row 3791: picking a filter must not push the strip's start out of view. The strip moves only as far
 * as it needs to show the chosen tab (`inline: 'nearest'` does nothing when the tab is already fully
 * visible); centring it cut the first tabs after every pick.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});

import { OrdersFilters } from './OrdersFilters';

const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');

afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

describe('OrdersFilters strip', () => {
  it('scrolls no further than needed to show the chosen filter', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(
      <OrdersFilters
        statusFilter="all"
        onStatusFilterChange={() => {}}
        search=""
        onSearchChange={() => {}}
      />
    );
    expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  // `nearest` alone leaves the chosen filter flush at the edge, with nothing saying that more follow. jsdom has no layout,
  // so this holds the strip's scroll padding, which the browser adds to the distance it scrolls.
  it('keeps room beside the chosen filter for the next one to show', () => {
    const { container } = render(
      <OrdersFilters
        statusFilter="confirmed"
        onStatusFilterChange={() => {}}
        search=""
        onSearchChange={() => {}}
      />
    );
    const strip = container.querySelector('[aria-pressed="true"]')!.parentElement!;
    expect(strip.className).toContain('[scroll-padding-inline:2.5rem]');
  });
});
