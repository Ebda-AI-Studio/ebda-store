'use client';

import { useEffect, useRef } from 'react';
import { requestConfirm } from '@/hooks/useConfirm';
import { useT } from '@/i18n/useT';

/**
 * Unsaved-changes guard (UX audit #6). While `dirty` is true:
 *  - closing/reloading the tab asks the browser's own "leave site?" prompt (beforeunload);
 *  - clicking an in-app link to another page, or pressing the browser/phone Back, opens the admin's confirm dialog
 *    (`requestConfirm`, never `window.confirm`) in the page language.
 * "Stay" keeps the form; "Leave" proceeds. Programmatic `router.push` calls are NOT intercepted (the app router has no
 * hook for them), so a page that navigates itself after Save simply clears `dirty` first.
 */
/** The pending "drop the sentinel" timer; a guard that re-arms (autosave toggles `dirty` often) cancels it and reuses the entry. */
let pendingPop: ReturnType<typeof setTimeout> | null = null;

export function useUnsavedChangesGuard(dirty: boolean): void {
  const t = useT('components.unsavedGuard');
  // Always the latest copy without re-subscribing every listener on each render.
  const copy = useRef({
    object: t('object'),
    consequence: t('consequence'),
    confirmLabel: t('confirmLabel'),
  });
  copy.current = {
    object: t('object'),
    consequence: t('consequence'),
    confirmLabel: t('confirmLabel'),
  };

  useEffect(() => {
    if (!dirty) return;
    let bypass = false; // set while we let a confirmed navigation through
    let asking = false;

    const ask = () =>
      requestConfirm({
        object: copy.current.object,
        consequence: copy.current.consequence,
        confirmLabel: copy.current.confirmLabel,
        tone: 'danger',
      });

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    const onClick = (e: MouseEvent) => {
      if (bypass || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return; // external: beforeunload covers it
      // Same page (hash jump, same path + query): not leaving the form.
      if (url.pathname === window.location.pathname && url.search === window.location.search)
        return;
      e.preventDefault();
      e.stopPropagation();
      if (asking) return;
      asking = true;
      void ask().then(ok => {
        asking = false;
        if (!ok) return;
        bypass = true;
        a.click(); // re-fire through the app's own Link handling
        bypass = false;
      });
    };

    // Back / swipe-back: park one sentinel entry so the first Back lands on a same-URL entry we can intercept.
    const sentinel = { __unsavedGuard: true };
    if (pendingPop) {
      clearTimeout(pendingPop);
      pendingPop = null;
    }
    const alreadyParked = (window.history.state as { __unsavedGuard?: boolean } | null)
      ?.__unsavedGuard;
    if (!alreadyParked) window.history.pushState(sentinel, '', window.location.href);
    let sentinelActive = true;
    const onPopState = () => {
      if (!sentinelActive || bypass) return;
      sentinelActive = false; // the sentinel was just popped
      void ask().then(ok => {
        if (ok) {
          bypass = true;
          window.history.back();
        } else {
          window.history.pushState(sentinel, '', window.location.href);
          sentinelActive = true;
        }
      });
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      // Saved / reset while the sentinel is still on top: drop it so Back is not a dead press. Deferred, and only when
      // the URL did not change: a save that is followed by a navigation (the page switcher) REPLACES the sentinel
      // entry itself, and a `history.back()` fired first would land that navigation on the previous page.
      if (sentinelActive) {
        const startHref = window.location.href;
        pendingPop = setTimeout(() => {
          pendingPop = null;
          if (
            window.location.href === startHref &&
            (window.history.state as { __unsavedGuard?: boolean } | null)?.__unsavedGuard
          ) {
            window.history.back();
          }
        }, 300);
      }
    };
  }, [dirty]);
}
