'use client';
import { useEffect, useRef, useState } from 'react';
import Link from '../../components/StoreLink';
import type { CategoryStripProps } from '../types';

/**
 * Category row as text chips (Ruling B1-2): the fastest first-screen path to a
 * category for stores whose photos carry the page (Qamar Atelier). Text only,
 * one horizontal scroll row with snap, 44px targets, logical spacing (RTL-safe:
 * the flex row starts at the inline-start edge, so Arabic scrolls from the right).
 * A fade on the inline end says there are chips past the edge; it is drawn only while
 * the row really is scrolled short of that edge, so it never lies once you reach the end.
 *
 * `prefetch={false}` (Ruling PERF-PREFETCH-1): every chip is the same page with another query
 * string, so the default fetched one loading shell per category the moment the row came near the screen.
 */
export function CategoryChips({
  categories,
  urlPrefix = '',
  isRtl,
}: Pick<CategoryStripProps, 'categories' | 'urlPrefix' | 'isRtl'>) {
  const rowRef = useRef<HTMLUListElement>(null);
  // Whether the row is scrolled short of its inline end, i.e. whether there are chips past the edge.
  // The fade below is only drawn while that is true, so it never claims there is more to see when the
  // shopper has already reached the last chip.
  const [hasMore, setHasMore] = useState(false);
  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      setHasMore(max > 1 && Math.abs(el.scrollLeft) < max - 1);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    sizes?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      sizes?.disconnect();
    };
  }, [categories]);

  if (!categories || categories.length === 0) return null;
  const fade = hasMore
    ? `linear-gradient(to ${isRtl ? 'left' : 'right'}, #000 calc(100% - 2rem), transparent)`
    : undefined;
  return (
    <nav aria-label={isRtl ? 'الأقسام' : 'Categories'} data-section="category-chips">
      <ul
        ref={rowRef}
        style={fade ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
        className="mx-auto flex max-w-7xl snap-x scroll-px-4 sm:scroll-px-6 lg:scroll-px-8 gap-2 overflow-x-auto px-4 py-4 sm:px-6 lg:px-8 [scrollbar-width:none]"
      >
        {categories.map(c => (
          <li key={c.id} className="shrink-0 snap-start">
            <Link
              href={`${urlPrefix}/products?category=${encodeURIComponent(c.slug)}`}
              prefetch={false}
              className="inline-flex min-h-[44px] items-center rounded-[var(--radius)] border border-input px-4 text-sm text-foreground hover:border-foreground"
            >
              {isRtl ? c.nameAr || c.name : c.name || c.nameAr}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
