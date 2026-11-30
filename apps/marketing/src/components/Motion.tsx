'use client';

import { useEffect, useRef, type ReactNode } from 'react';

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** True where `animation-timeline: view()` exists: the story's --p and the section reveals are then pure CSS. */
const cssScrollTimeline = () =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('animation-timeline: view()');

/** Adds `.in` once the element scrolls into view; the content is visible without it. */
export function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion() || typeof IntersectionObserver === 'undefined') return;
    // `armed` hides only what the reveal will draw in; without JS everything stays drawn.
    el.classList.add('armed');
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          el.classList.add('in');
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -15% 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/**
 * Section reveals for browsers WITHOUT scroll-driven animations: tags `[data-rv]` as it scrolls into view (one
 * IntersectionObserver, no scroll handler). Browsers that have `animation-timeline: view()` do this in pure CSS and this
 * does nothing. Reduced motion: nothing moves. Only opacity and a small translateY (so RTL is the same by construction).
 */
export function ScrollFx() {
  useEffect(() => {
    if (reducedMotion() || cssScrollTimeline() || typeof IntersectionObserver === 'undefined')
      return;
    const els = Array.from(document.querySelectorAll<HTMLElement>('[data-rv]'));
    const root = document.documentElement;
    root.classList.add('rv-js');
    const io = new IntersectionObserver(
      entries => {
        for (const e of entries)
          if (e.isIntersecting) {
            e.target.classList.add('rv-in');
            io.unobserve(e.target);
          }
      },
      { rootMargin: '0px 0px -10% 0px' }
    );
    els.forEach(el => io.observe(el));
    return () => {
      io.disconnect();
      root.classList.remove('rv-js');
    };
  }, []);
  return null;
}
