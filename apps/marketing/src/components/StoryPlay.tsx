'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BRAND } from '@ebda/shared/brand';
import type { StoryCopy } from '../lib/content';
import { STORY_FRAMES } from '../lib/story-frames';
import '@/app/story.css';
import { Phone } from './Devices';
import { reducedMotion } from './Motion';
import { Notice } from './Notice';

/** How long steps 1 to 3 stand before the next one comes, in ms. Step 4 is the end. */
const HOLD = [4600, 3400, 3800] as const;
const LAST: number = STORY_FRAMES.length;

/** The first step: the setup's own "name your store" screen (apps/admin onboarding, StoreStep) under the new shop's header. */
function SetupScreen({ copy }: { copy: StoryCopy['setup'] }) {
  return (
    <div className="story-setup">
      <p className="story-setup-h">{copy.title}</p>
      <p className="story-setup-l">{copy.name}</p>
      <p className="story-setup-f">
        <span className="story-setup-type">{copy.nameValue}</span>
      </p>
      <p className="story-setup-l">{copy.link}</p>
      <p className="story-setup-f" dir="ltr">
        <span className="story-setup-link">
          {copy.linkValue}
          <span>.{BRAND.hosts.storeZone}</span>
        </span>
      </p>
      <p className="story-setup-ok">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
        </svg>
        {copy.available}
      </p>
      <p className="story-setup-l">{copy.logo}</p>
      <p className="story-setup-logo">
        {/* the logo out of the shop's own header picture, larger */}
        <img src={`/devices/${STORY_FRAMES[0].name}.webp`} alt="" loading="lazy" decoding="async" />
      </p>
      <p className="story-setup-next">{copy.next}</p>
    </div>
  );
}

/**
 * The Dahab store assembling in a phone, one complete screen per step (Ruling STORY-PLAYS-1): the name, link and logo, the products,
 * the colours and photos, the finished store with its notifications. It plays by itself while the phone is in view, stands still when it
 * is not (or the tab is in the background), ends on step 4 and never repeats. Choosing a step stops it there. A step comes only when its
 * picture is decoded, and it slides in as a whole over the last one, so no half-drawn or see-through screen is ever shown.
 * The server renders the finished store: that is what no-JS, reduced motion and crawlers get.
 */
export function StoryPlay({ copy, sampleNote }: { copy: StoryCopy; sampleNote: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(LAST);
  const [plays, setPlays] = useState(false); // false = still: the server's markup, or reduced motion
  const [inView, setInView] = useState(false);
  const [chosen, setChosen] = useState(false);

  useEffect(() => {
    const el = stage.current;
    if (!el || reducedMotion() || typeof IntersectionObserver === 'undefined') return;
    setPlays(true);
    setStep(1);
    let onScreen = false;
    const update = () => setInView(onScreen && !document.hidden);
    const io = new IntersectionObserver(
      entries => {
        onScreen = entries[entries.length - 1]!.isIntersecting;
        update();
      },
      { threshold: 0.4 }
    );
    io.observe(el);
    document.addEventListener('visibilitychange', update);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    if (!plays || !inView || chosen || step >= LAST) return;
    let live = true;
    const next = stage.current?.querySelector<HTMLImageElement>(`[data-f="${step + 1}"] img`);
    if (next) next.loading = 'eager';
    const held = new Promise(done => setTimeout(done, HOLD[step - 1]));
    // a picture that does not load keeps the step that stands: it is complete
    void Promise.all([held, next?.decode()]).then(
      () => live && setStep(step + 1),
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [plays, inView, chosen, step]);

  // The templates below are `content-visibility: auto`: lay them out and decode their photos at idle, not while the visitor scrolls to them.
  useEffect(() => {
    const warm = () => {
      const looks = document.getElementById('looks');
      looks?.setAttribute('data-warm', '');
      looks?.querySelectorAll<HTMLImageElement>('img').forEach(img => {
        img.loading = 'eager';
        void img.decode?.().catch(() => undefined);
      });
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(warm);
    else setTimeout(warm, 800);
  }, []);

  const at = (n: number) => (n === step ? 'now' : n < step ? 'past' : 'next');
  const noticePlay = step < LAST ? 'wait' : inView ? 'run' : 'hold';
  return (
    <section id="story" className="story" aria-labelledby="story-h">
      <div className="wrap story-grid">
        <div className="story-copy">
          <h2 id="story-h">{copy.title}</h2>
          <ol className="story-steps">
            {copy.steps.map((s, i) => (
              <li key={s.t} data-at={at(i + 1)}>
                <button
                  type="button"
                  aria-current={step === i + 1 ? 'step' : undefined}
                  onClick={() => {
                    setChosen(true);
                    setStep(i + 1);
                  }}
                >
                  <span className="story-step-n" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="story-step-t">{s.t}</span>
                  <span className="story-step-d">{s.d}</span>
                </button>
              </li>
            ))}
          </ol>
          <p className="adm-note" data-sample-label="">
            {sampleNote}
          </p>
          {/* the notifications once, as text; the ones in the phone belong to its picture */}
          <ul className="sr-only">
            {copy.toasts.map(n => (
              <li key={n.d}>
                {n.t}. {n.d}
              </li>
            ))}
          </ul>
        </div>
        <div
          className="story-stage"
          ref={stage}
          role="img"
          aria-label={copy.phoneLabel}
          data-plays={plays && inView ? '' : undefined}
        >
          <Phone className="story-phone">
            <div className="story-screen">
              {STORY_FRAMES.map((f, i) => (
                <div className="story-layer" data-f={i + 1} data-at={at(i + 1)} key={f.name}>
                  <picture>
                    <source type="image/avif" srcSet={`/devices/${f.name}.avif`} />
                    <img
                      src={`/devices/${f.name}.webp`}
                      width={f.w}
                      height={f.h}
                      alt=""
                      loading="lazy" // below the hero, whose phone is the largest paint
                      decoding="async"
                    />
                  </picture>
                  {i === 0 ? <SetupScreen copy={copy.setup} /> : null}
                  {i === 2 ? (
                    <div className="story-colours">
                      <span>{copy.colours}</span>
                      <i style={{ '--c': '#4A5A66' } as CSSProperties} />
                      <i style={{ '--c': '#7B3F4B' } as CSSProperties} />
                      <i style={{ '--c': '#9A6E2A' } as CSSProperties} data-on="" />
                      <i style={{ '--c': '#121212' } as CSSProperties} />
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
            <ol
              // a fresh list each time step 4 comes, so it starts with the first one again
              key={step === LAST ? 'on' : 'off'}
              className="ebda-notices story-notices"
              data-at={step === LAST ? 'now' : 'next'}
              data-play={plays ? noticePlay : undefined}
            >
              {copy.toasts.map((n, i) => (
                <Notice key={n.d} app={copy.app} now={copy.now} title={n.t} line={n.d} i={i} />
              ))}
            </ol>
          </Phone>
        </div>
      </div>
    </section>
  );
}
