'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ConnectionLineState } from '@ebda/ui/session-watch';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';

/** A press is answered for at least this long: offline, an attempt fails faster than the eye can see. */
const PRESSED_MS = 1_000;

/**
 * "No connection, we are trying again." `page` stands in for a page that cannot open yet; `bar` lies under the top bar of a page
 * that is already open and leaves it, and what was typed, as it is.
 */
export function ConnectionLine({ state, as }: { state: ConnectionLineState; as: 'page' | 'bar' }) {
  const t = useT('common.connection');
  const router = useRouter();
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => setPressed(false), PRESSED_MS);
    return () => clearTimeout(timer);
  }, [pressed]);

  const button = (
    <Button
      type="button"
      variant="outline"
      className="min-w-32"
      aria-disabled={pressed}
      onClick={() => {
        if (pressed) return;
        setPressed(true);
        state.tryNow();
      }}
    >
      {pressed ? t('trying') : t('tryNow')}
    </Button>
  );

  if (as === 'page') {
    return (
      <div
        data-testid="connection-page"
        className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-4 text-center"
      >
        <div role="status" className="max-w-sm">
          <p className="text-balance text-lg font-semibold text-foreground">{t('line')}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t('opensByItself')}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {button}
          {state.offerSignIn && (
            <Button type="button" variant="ghost" onClick={() => router.push('/login')}>
              {t('signInAgain')}
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid="connection-bar"
      className="fixed inset-x-4 top-[calc(env(safe-area-inset-top,0px)+4.5rem)] z-[90] mx-auto flex max-w-lg items-center justify-between gap-3 rounded-md bg-card p-2 ps-4 shadow-md ring-1 ring-border"
    >
      <p role="status" className="text-balance text-sm font-medium text-foreground">
        {t('line')}
      </p>
      {button}
    </div>
  );
}
