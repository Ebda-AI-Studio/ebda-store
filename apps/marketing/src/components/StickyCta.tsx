'use client';

import { useEffect, useRef, useState } from 'react';
import { SIGNUP_URL, type Locale } from '../lib/site';
import { SiteLink } from './SiteLink';

/**
 * Mobile-only bottom button (designer M1): appears once the hero has scrolled away, hides again at the very end of the
 * page. One IntersectionObserver on the hero, no scroll handler. The CSS shows it below 900px only. Translate + opacity.
 */
export function StickyCta({
  label,
  locale,
  href = SIGNUP_URL,
}: {
  label: string;
  locale: Locale;
  href?: string;
}) {
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const hero = document.querySelector('main > .hero');
    const end = document.querySelector('.site-footer');
    if (!hero || typeof IntersectionObserver === 'undefined') return;
    let heroOut = false;
    let endIn = false;
    // the price cards carry their own button per plan: this one would cover it and drop the chosen plan
    let pricesIn = false;
    const apply = () => setShow(heroOut && !endIn && !pricesIn);
    const a = new IntersectionObserver(([e]) => {
      heroOut = !e.isIntersecting;
      apply();
    });
    const b = new IntersectionObserver(([e]) => {
      endIn = e.isIntersecting;
      apply();
    });
    const prices = document.getElementById('pricing');
    const p = new IntersectionObserver(([e]) => {
      pricesIn = e.isIntersecting;
      apply();
    });
    a.observe(hero);
    if (end) b.observe(end);
    if (prices) p.observe(prices);
    return () => {
      a.disconnect();
      b.disconnect();
      p.disconnect();
    };
  }, []);
  return (
    <div ref={ref} className="sticky-cta" data-show={show ? 'true' : 'false'} aria-hidden={!show}>
      <SiteLink
        href={href}
        locale={locale}
        className="btn btn-primary btn-lg"
        tabIndex={show ? undefined : -1}
      >
        {label}
      </SiteLink>
    </div>
  );
}
