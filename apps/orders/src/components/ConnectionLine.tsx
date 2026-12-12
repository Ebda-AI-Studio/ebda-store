'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ConnectionLineState } from '@ebda/ui/session-watch';
import { useLanguage } from '@/contexts/LanguageContext';

/** A press is answered for at least this long: offline, an attempt fails faster than the eye can see. */
const PRESSED_MS = 1_000;

/** The orders app's copy of the admin's ConnectionLine: `page` before a page can open, `bar` over an open one. */
export function ConnectionLine({ state, as }: { state: ConnectionLineState; as: 'page' | 'bar' }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => setPressed(false), PRESSED_MS);
    return () => clearTimeout(timer);
  }, [pressed]);

  const button = (
    <button
      type="button"
      aria-disabled={pressed}
      onClick={() => {
        if (pressed) return;
        setPressed(true);
        state.tryNow();
      }}
      className="inline-flex h-12 min-w-32 shrink-0 items-center justify-center rounded-full border border-border bg-card px-4 text-sm font-semibold text-foreground active:bg-muted/60 aria-disabled:opacity-50"
    >
      {pressed ? t.connection.trying : t.connection.tryNow}
    </button>
  );

  if (as === 'page') {
    return (
      <div
        data-testid="connection-page"
        className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 text-center"
      >
        <div role="status" className="max-w-sm">
          <p className="text-balance text-lg font-semibold text-foreground">{t.connection.line}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t.connection.opensByItself}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {button}
          {state.offerSignIn && (
            <button
              type="button"
              onClick={() => router.push('/login')}
              className="inline-flex h-12 items-center justify-center rounded-full px-4 text-sm font-semibold text-foreground active:bg-muted/60"
            >
              {t.connection.signInAgain}
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid="connection-bar"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 4.5rem)' }}
      className="fixed inset-x-4 z-50 mx-auto flex max-w-lg items-center justify-between gap-3 rounded-2xl bg-card p-2 ps-4 shadow-md ring-1 ring-border"
    >
      <p role="status" className="text-balance text-sm font-medium text-foreground">
        {t.connection.line}
      </p>
      {button}
    </div>
  );
}
