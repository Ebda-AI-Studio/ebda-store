'use client';

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { StoryStep } from '../lib/content';
import { STORY_FRAMES } from '../lib/story-frames';
import { Phone } from './Devices';

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** True where `animation-timeline: view()` exists: the story's --p and the section reveals are then pure CSS. */
const cssScrollTimeline = () =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('animation-timeline: view()');

/**
 * The pinned scroll story: the Dahab store assembling inside a phone, one frame per step
 * (name + logo, products, colours + photos, first order) and then the order notifications. Five beats, scrubbed
 * by scroll progress: --p (0..1) is the only moving part and CSS maps it to opacity/transform. The server renders
 * the beginning (frame 1, --p 0) so the first paint is where the scroll script leaves it; no-JS and reduced-motion
 * get the finished store in normal flow (the default CSS; the pin is behind `(scripting: enabled)`), as do crawlers.
 * The frames are screenshots of the Dahab look A fragment (scripts/story-frames/make.mjs).
 */
export function StoryScroll({
  title,
  steps,
  toasts,
  phoneLabel,
  sampleNote,
}: {
  title: string;
  steps: StoryStep[];
  toasts: { t: string; d: string }[];
  phoneLabel: string;
  /** Said under the steps: the orders in the phone's notices are samples. */
  sampleNote: string;
}) {
  const ref = useRef<HTMLElement>(null);

  // Smooth frame swaps (Ruling STORE-IPHONE-1): the later frames are lazy, so fetch and DECODE them off the main thread once the page is idle;
  // by the time the scroll crossfades to one it is already a bitmap, never a decode on the scroll path.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const warm = () => {
      el.querySelectorAll<HTMLImageElement>('.story-frame img').forEach(img => {
        img.loading = 'eager';
        void img.decode?.().catch(() => undefined);
      });
      // The templates section below is `content-visibility: auto`: its first layout, paint and image decode used to land as 50-60ms frames at the
      // end of the story scroll (4x CPU). Lay it out and decode its photos now, at idle; `.looks[data-warm]` keeps paint containment (globals.css).
      const looks = document.getElementById('looks');
      if (looks) {
        looks.setAttribute('data-warm', '');
        looks.querySelectorAll<HTMLImageElement>('img').forEach(img => {
          img.loading = 'eager';
          void img.decode?.().catch(() => undefined);
        });
      }
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(warm);
    else setTimeout(warm, 800);
  }, []);

  useEffect(() => {
    const el = ref.current;
    // The pin and the scrub exist only where the CSS applies them: (scripting: enabled) + no-preference. Anywhere
    // else the page is the static finished store and --p must stay at its CSS default.
    if (
      !el ||
      reducedMotion() ||
      !window.matchMedia('(scripting: enabled) and (prefers-reduced-motion: no-preference)')
        .matches ||
      // browsers with scroll-driven animations get --p from CSS (`animation-timeline: view()`, globals.css): no scroll
      // listener, no main-thread work per tick. The JS below is the fallback for the rest.
      cssScrollTimeline()
    )
      return;
    // Scroll-linked, not time-triggered: one number (--p, 0..1 across the pinned stretch) is the whole state;
    // CSS turns it into opacity/transform only. Geometry is measured once (and on resize), never per frame,
    // so a scroll tick does one write and no layout read.
    let top = 0;
    let span = 0;
    let last = -1;
    let raf = 0;
    const measure = () => {
      top = el.getBoundingClientRect().top + window.scrollY;
      span = el.offsetHeight - window.innerHeight;
    };
    const update = () => {
      raf = 0;
      const p = span > 0 ? Math.min(1, Math.max(0, (window.scrollY - top) / span)) : 1;
      if (Math.abs(p - last) < 0.0005) return;
      last = p;
      el.style.setProperty('--p', p.toFixed(4));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onResize = () => {
      measure();
      last = -1;
      onScroll();
    };
    let listening = false;
    const io = new IntersectionObserver(entries => {
      const e = entries[entries.length - 1];
      if (e.isIntersecting && !listening) {
        listening = true;
        measure();
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onResize);
        onScroll();
      } else if (!e.isIntersecting && listening) {
        listening = false;
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onResize);
      }
    });
    // anything above the story that changes the page height (font swap, lazy image) moves `top`: watch the body too
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    ro?.observe(el);
    ro?.observe(document.body);
    void document.fonts?.ready.then(onResize);
    measure();
    update();
    io.observe(el);
    return () => {
      io.disconnect();
      ro?.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <section id="story" ref={ref} className="story" aria-labelledby="story-h">
      <div className="story-sticky">
        <div className="wrap story-grid">
          <div className="story-copy">
            <h2 id="story-h">{title}</h2>
            <ol className="story-steps">
              {steps.map((s, i) => (
                <li key={s.t} data-n={i + 1} style={{ '--k': i } as CSSProperties}>
                  <span className="story-step-t">{s.t}</span>
                  <span className="story-step-d">{s.d}</span>
                </li>
              ))}
            </ol>
            <p className="adm-note" data-sample-label="">
              {sampleNote}
            </p>
          </div>
          <div className="story-stage" role="img" aria-label={phoneLabel}>
            <Phone className="story-phone">
              <div className="story-screen">
                {STORY_FRAMES.map((f, i) => (
                  <picture
                    className="story-frame"
                    data-f={i + 1}
                    key={f.name}
                    style={{ '--k': i } as CSSProperties}
                  >
                    <source type="image/avif" srcSet={`/devices/${f.name}.avif`} />
                    <img
                      src={`/devices/${f.name}.webp`}
                      width={f.w}
                      height={f.h}
                      alt=""
                      // the story is below the night hero, whose phone is the largest paint and
                      // loads at high priority: no frame competes with it, the idle warm-up above
                      // fetches and decodes them before the scroll reaches the story
                      loading="lazy"
                      decoding="async"
                    />
                  </picture>
                ))}
              </div>
              <ol className="story-toasts" aria-hidden="true">
                {toasts.map((n, i) => (
                  <li key={n.t} className="story-toast" style={{ '--i': i } as CSSProperties}>
                    <span className="toast-mark" />
                    <span>
                      <strong>{n.t}</strong>
                      <span>{n.d}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </Phone>
          </div>
        </div>
      </div>
    </section>
  );
}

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
