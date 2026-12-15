'use client';

import { useEffect } from 'react';

/**
 * The header has a night state while it sits over the night hero and goes back to cream once the hero has scrolled under it (Ruling HOME-MORE-TECH-1).
 * Without JavaScript the header simply stays night on this page (home-tech.css), which is readable; with it, one IntersectionObserver on the hero writes
 * `data-hero-over` on <html>. No scroll handler, no layout, only colours change.
 */
export function HeroHeaderTone() {
  useEffect(() => {
    const hero = document.querySelector('main > .ebda-hero-night');
    const header = document.querySelector('.site-header');
    if (!hero || !header || typeof IntersectionObserver === 'undefined') return;
    const root = document.documentElement;
    const io = new IntersectionObserver(
      ([e]) => {
        root.dataset.heroOver = e.isIntersecting ? 'true' : 'false';
      },
      // the hero counts as "under the header" while any of it is still below the header's own bottom edge
      { rootMargin: `-${Math.round(header.getBoundingClientRect().height)}px 0px 0px 0px` }
    );
    io.observe(hero);
    return () => {
      io.disconnect();
      delete root.dataset.heroOver;
    };
  }, []);
  return null;
}
