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
    const hero = document.querySelector('main > .hero, main .wa-head');
    const end = document.querySelector('.site-footer');
    if (!hero || typeof IntersectionObserver === 'undefined') return;
    let heroOut = false;
    let endIn = false;
    const apply = () => setShow(heroOut && !endIn);
    const a = new IntersectionObserver(([e]) => {
      heroOut = !e.isIntersecting;
      apply();
    });
    const b = new IntersectionObserver(([e]) => {
      endIn = e.isIntersecting;
      apply();
    });
    a.observe(hero);
    if (end) b.observe(end);
    return () => {
      a.disconnect();
      b.disconnect();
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
