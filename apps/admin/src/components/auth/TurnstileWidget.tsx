'use client';

import { useEffect, useRef } from 'react';

/**
 * Cloudflare Turnstile on the merchant signup form (fake-store hardening).
 *
 * Renders NOTHING while NEXT_PUBLIC_TURNSTILE_SITE_KEY is unset, so the form behaves exactly as before until the key
 * exists. With it set, the widget mints a single-use token that the API checks server-side against TURNSTILE_SECRET_KEY
 * (apps/api/src/lib/turnstile.ts); a signup without a valid one is refused there, not here. Both halves are off by
 * default on purpose: adding the keys is the whole switch.
 */

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
const SCRIPT_ID = 'cf-turnstile-script';
// render=explicit: the widget is placed and rendered by this component, never by an implicit scan of the page.
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/** The configured site key, or '' when Turnstile is off. The page uses it to know whether to insist on a token. */
export function turnstileSiteKey(): string {
  return SITE_KEY;
}

let loading: Promise<TurnstileApi> | null = null;

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const done = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('no turnstile'));
    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', done, { once: true });
      existing.addEventListener('error', () => reject(new Error('turnstile script failed')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', () => reject(new Error('turnstile script failed')), {
      once: true,
    });
    document.head.appendChild(script);
  });
  return loading;
}

export function TurnstileWidget({
  onToken,
  language,
  resetKey,
}: {
  /** Called with the token when the challenge passes, and with '' when it expires or fails. */
  onToken: (token: string) => void;
  language: 'ar' | 'en';
  /** Change this to discard the current token and solve again (after a failed submit). */
  resetKey: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    if (!SITE_KEY) return;
    let cancelled = false;
    loadScript()
      .then(api => {
        if (cancelled || !box.current || widgetId.current) return;
        widgetId.current = api.render(box.current, {
          sitekey: SITE_KEY,
          language,
          theme: 'auto',
          callback: (token: string) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(''),
          'error-callback': () => onTokenRef.current(''),
        });
      })
      .catch(() => onTokenRef.current(''));
    return () => {
      cancelled = true;
    };
  }, [language]);

  useEffect(() => {
    if (!resetKey || !widgetId.current || !window.turnstile) return;
    onTokenRef.current('');
    window.turnstile.reset(widgetId.current);
  }, [resetKey]);

  if (!SITE_KEY) return null;
  return <div ref={box} className="min-h-[65px]" />;
}
