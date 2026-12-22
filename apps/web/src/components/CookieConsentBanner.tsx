'use client';

import { useEffect, useRef, useState } from 'react';
import Link from './StoreLink';
import { useConsent } from '../contexts/ConsentContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreUrl } from '../contexts/StoreContext';
import { CONSENT_UI } from '@ebda/shared/tracking';

/**
 * Bottom-anchored cookie consent banner. Only renders when the visitor
 * hasn't yet made a consent decision (no `force-cookie-consent` cookie).
 *
 * Three options:
 *   - Accept all     → marketing=true, cookie written, page reloads
 *   - Reject all     → marketing=false, cookie written, page reloads
 *   - Customize      → opens the CookiePreferencesModal for granular control
 *
 * Regulatory context: required by GDPR Art. 6(a), ePrivacy Directive,
 * and applicable GCC data-protection law (see
 * docs/privacy/data-map.md). The "Reject"
 * option must be as prominent and easy to click as "Accept" — that's
 * why both are primary-style buttons, not "Accept" prominent + "Reject"
 * buried in a sub-menu (a pattern regulators have specifically flagged
 * as "dark patterns" / non-compliant).
 */
const CONSENT_BTN =
  'inline-flex min-h-11 flex-1 items-center justify-center rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:px-3 sm:text-sm md:flex-none md:px-5';

/**
 * How long the bar ignores pointers after it appears: seeing something new and stopping a tap takes about a quarter of a
 * second, and the tap itself is already moving. Reading the sentence and choosing takes longer, so a real answer is not slowed.
 */
const ARM_MS = 500;

export function CookieConsentBanner() {
  const { hasDecided, setConsent, openPreferences } = useConsent();
  const { isRtl } = useLanguage();
  const storeUrl = useStoreUrl();
  // Admin live-preview iframe (see below). Read AFTER mount: window.top / location are not
  // known on the server, so reading them during render hydrated differently in the iframe.
  const [inPreviewFrame, setInPreviewFrame] = useState(false);
  useEffect(() => {
    const inIframe = window.top !== window.self;
    const hasPreviewParam =
      window.location.search.includes('_preview=') ||
      window.location.search.includes('_layoutDraft=');
    setInPreviewFrame(inIframe || hasPreviewParam);
  }, []);

  // Audit 2026-11-03 #8: the strip is a fixed element in the first HTML, and the Arabic web font swapping in
  // re-wrapped its text (+/- 23 px of height) after first paint: two layout shifts on every first visit
  // (0.03 each). It now mounts once fonts are ready (or after 1.2 s, whichever is first), so it is laid out
  // once, with its final text metrics. It is a consent notice, not content: 1.2 s at most is not a delay a
  // regulator reads as hiding the choice, and no tracking runs before it either way.
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let done = false;
    const go = () => {
      if (!done) {
        done = true;
        setFontsReady(true);
      }
    };
    const timer = setTimeout(go, 1200);
    document.fonts?.ready.then(go, go);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, []);

  // The bar mounts late, so it can appear under a finger that is already aimed at, or down on, "Sign in" or a product: the
  // tap then lands on "Reject" or "Accept". A pointer click counts on the bar only if its press STARTED on the bar, and for
  // the first moment (ARM_MS below) a cover over the bar takes the pointers. Listening starts here, before the bar mounts.
  // A keyboard or screen-reader click has detail 0 and counts from the start.
  useEffect(() => {
    let began = false;
    const down = (e: Event) => {
      // A press on the cover began before the bar took presses, though the cover is inside the bar.
      const t = e.target instanceof Element ? e.target : null;
      began = !t?.closest('[data-cookie-banner]') || t.closest('[data-cookie-arming]') !== null;
    };
    const cancel = () => {
      began = false;
    };
    const click = (e: MouseEvent) => {
      const stale = began && e.detail > 0;
      began = false;
      if (stale && e.target instanceof Element && e.target.closest('[data-cookie-banner]')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('click', click, true);
    };
  }, []);

  // The bar covers part of the screen: the buy and checkout bars measure the free area again when it comes and goes.
  const shown = !hasDecided && !inPreviewFrame && fontsReady;
  useEffect(() => {
    window.dispatchEvent(new Event('resize'));
  }, [shown]);

  // A tap already on its way when the bar appears does nothing. It is NOT passed on to the page: behind the bar can be the
  // button that places the order (checkout/PaymentStep.tsx), and nobody aimed at that either.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!shown) return setArmed(false);
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  // While it is unanswered the bar must not be the end of the page: the same room is added below the content
  // (globals.css), so the last button of a page can always be scrolled above it.
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (!shown || !el) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--cookie-bar-h', `${el.offsetHeight}px`);
    measure();
    root.setAttribute('data-cookie-bar', '');
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    sizes?.observe(el);
    return () => {
      sizes?.disconnect();
      root.removeAttribute('data-cookie-bar');
      root.style.removeProperty('--cookie-bar-h');
    };
  }, [shown]);

  // Don't render once the user has decided. The footer "Cookie preferences"
  // link is how they get back to change their mind later.
  if (hasDecided) return null;

  // Suppress in admin live-preview iframe context. Ahmad 2026-05-20: the
  // banner kept reappearing in the page-builder preview every iframe reload
  // because the iframe is a separate browsing context with no consent cookie.
  // Two signals — `window.top !== window.self` (we're framed) AND the
  // `?_preview=` query param (admin live-preview injects it). Either one is
  // sufficient. Real visitors hit the storefront top-level and see the
  // banner normally.
  if (inPreviewFrame) return null;

  if (!fontsReady) return null;

  const c = CONSENT_UI[isRtl ? 'ar' : 'en'];

  // COOKIE-UI-1: the family's one cookie bar (words, order and height budget in @ebda/shared consent-ui).
  // On a phone it is a single compact bar (<= 12% of the viewport) above the tab bar: one short sentence with
  // the Customize link, then Reject and Accept as equals. Customize is a link, not a third button. From md it
  // is the roomy bar across the page.
  return (
    <div
      ref={bar}
      role="dialog"
      data-cookie-banner
      aria-modal="false"
      aria-label={c.label}
      aria-describedby="cookie-banner-body"
      className="fixed bottom-[calc(var(--bottom-tab-h)+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 z-[100] border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 shadow-lg"
      dir={isRtl ? 'rtl' : 'ltr'}
    >
      {!armed && <div aria-hidden="true" data-cookie-arming className="absolute inset-0 z-10" />}
      <div className="mx-auto max-w-7xl px-4 py-2 sm:px-6 md:py-4 lg:px-8">
        <div className="flex flex-col gap-0.5 md:flex-row md:items-center md:justify-between md:gap-6">
          <p
            id="cookie-banner-body"
            className="text-xs leading-snug text-muted-foreground md:text-sm md:leading-relaxed"
          >
            {c.text}
          </p>

          {/* ONE row: the two secondary links (plain underlined links, not buttons) and Reject / Accept, each a real
              44 px target (no exemption for consent controls, Ruling TAP-44-1). Reject and Accept are the SAME control
              (same fill, size, weight, one tap each): a regulator reads an accept-in-brand-colour / reject-outline pair
              as a dark pattern. Both take the neutral ink fill so neither pushes the brand. The links stay at their
              text width; the two buttons share the rest equally. */}
          <div className="flex items-center gap-x-2 text-xs text-muted-foreground md:flex-shrink-0 md:gap-x-4 md:text-sm">
            <Link
              href={storeUrl('/cookies')}
              prefetch={false}
              className="inline-flex min-h-11 min-w-11 flex-none items-center underline hover:text-foreground"
            >
              {c.more}
            </Link>
            <button
              type="button"
              data-consent="customize"
              onClick={openPreferences}
              className="inline-flex min-h-11 min-w-11 flex-none items-center underline underline-offset-4 hover:text-foreground"
            >
              {c.customize}
            </button>
            <button
              type="button"
              data-consent="reject"
              onClick={() => setConsent({ marketing: false })}
              className={`${CONSENT_BTN} bg-foreground text-background hover:bg-foreground/90`}
            >
              {c.reject}
            </button>
            <button
              type="button"
              data-consent="accept"
              onClick={() => setConsent({ marketing: true })}
              className={`${CONSENT_BTN} bg-foreground text-background hover:bg-foreground/90`}
            >
              {c.accept}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
