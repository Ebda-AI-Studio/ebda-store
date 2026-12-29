// @vitest-environment jsdom
/**
 * The category chip row's fade (Ruling B1-2): the fade on the inline end is drawn ONLY while the row is
 * scrolled short of that end, so it never claims there are more chips once the shopper has reached the
 * last one. These cases pin the condition the component computes (`hasMore`), not the CSS gradient's
 * pixels: the row is a real scroll container and jsdom reports 0 for both scrollWidth and clientWidth,
 * so the two measurements are supplied here.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../../apps/web/src/components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const { CategoryChips } = await import('../../apps/web/src/templates/shared/CategoryChips');

const SCROLL_WIDTH = 694;
const CLIENT_WIDTH = 390;
const MAX_SCROLL = SCROLL_WIDTH - CLIENT_WIDTH; // 304: what the branch measured on the live page

// jsdom lays nothing out, so both measurements read 0 and the component would always say "no more".
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get() {
      return this.closest?.('[data-section="category-chips"]') ? SCROLL_WIDTH : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return this.closest?.('[data-section="category-chips"]') ? CLIENT_WIDTH : 0;
    },
  });
});

// jsdom's CSS parser drops a gradient whose stop uses calc(), so the fade never reaches the style
// attribute even when the component sets it. The two properties are recorded as they are assigned
// instead, which is exactly what the component does; nothing about the component is stubbed.
type MaskRecord = Record<string, string>;
const maskStore = new WeakMap<object, MaskRecord>();
beforeAll(() => {
  const styleProto = Object.getPrototypeOf(document.createElement('div').style);
  for (const prop of ['maskImage', 'WebkitMaskImage']) {
    Object.defineProperty(styleProto, prop, {
      configurable: true,
      get(this: object) {
        return maskStore.get(this)?.[prop] ?? '';
      },
      set(this: object, value: string) {
        maskStore.set(this, { ...(maskStore.get(this) ?? {}), [prop]: value });
      },
    });
  }
});

afterEach(cleanup);

const CATEGORIES = [
  { id: 'c1', slug: 'caps', name: 'Caps', nameAr: 'كابات' },
  { id: 'c2', slug: 'flare', name: 'Flare Pants', nameAr: 'بناطيل واسعة' },
  { id: 'c3', slug: 'hoodies', name: 'Hoodies', nameAr: 'هوديز' },
];

const row = (container: HTMLElement) => container.querySelector('ul') as HTMLUListElement | null;

const fade = (container: HTMLElement) => row(container)?.style.maskImage ?? '';

describe('CategoryChips: the inline-end fade follows the scroll position', () => {
  it('draws the fade on the inline end while there are chips past the edge', () => {
    const { container } = render(<CategoryChips categories={CATEGORIES} />);
    expect(row(container)).not.toBeNull();
    expect(fade(container)).toContain('to right');
  });

  it('drops the fade once the row reaches its last chip, and brings it back when it scrolls away', () => {
    const { container } = render(<CategoryChips categories={CATEGORIES} />);
    const el = row(container)!;

    el.scrollLeft = MAX_SCROLL;
    fireEvent.scroll(el);
    expect(fade(container)).toBe('');

    el.scrollLeft = 0;
    fireEvent.scroll(el);
    expect(fade(container)).toContain('to right');
  });

  it('treats one pixel short of the end as still scrolled short, and the last pixel as the end', () => {
    const { container } = render(<CategoryChips categories={CATEGORIES} />);
    const el = row(container)!;

    el.scrollLeft = MAX_SCROLL - 2;
    fireEvent.scroll(el);
    expect(fade(container)).toContain('to right');

    el.scrollLeft = MAX_SCROLL - 1;
    fireEvent.scroll(el);
    expect(fade(container)).toBe('');
  });

  it('fades toward the inline end in Arabic, which is the left edge', () => {
    const { container } = render(<CategoryChips categories={CATEGORIES} isRtl />);
    expect(fade(container)).toContain('to left');
  });

  it('draws no fade when the row fits: nothing is past the edge', () => {
    const narrow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth')!;
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return this.closest?.('[data-section="category-chips"]') ? CLIENT_WIDTH : 0;
      },
    });
    try {
      const { container } = render(<CategoryChips categories={CATEGORIES} />);
      expect(fade(container)).toBe('');
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', narrow);
    }
  });

  it('renders nothing at all for a store with no categories', () => {
    const { container } = render(<CategoryChips categories={[]} />);
    expect(container.querySelector('nav')).toBeNull();
  });
});
