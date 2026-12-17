'use client';

import { useEffect, useRef } from 'react';
import { silentHistoryBack } from '@/hooks/silent-history-back';
import {
  confirmLeaveIfDirty,
  hasUnsavedChanges,
  registerUnsavedGuard,
} from '@/hooks/unsaved-navigation';
import { useT } from '@/i18n/useT';

/**
 * Unsaved-changes guard (UX audit #6). While `dirty` is true:
 *  - closing/reloading the tab asks the browser's own "leave site?" prompt (beforeunload);
 *  - clicking an in-app link to another page, or pressing the browser/phone Back, opens the admin's confirm dialog
 *    (`requestConfirm`, never `window.confirm`) in the page language;
 *  - code that navigates without a link (command palette, sign-out, language switch) calls
 *    `confirmLeaveIfDirty()` from `unsaved-navigation.ts`, which this hook registers with.
 * "Stay" keeps the form; "Leave" proceeds. A bare `router.push` elsewhere in the app is NOT intercepted: route it
 * through `confirmLeaveIfDirty()`.
 */

/** History entry we park below the current page so the first Back lands on a same-URL entry we can intercept. */
const SENTINEL = { __unsavedGuard: true };
const isSentinel = (s: unknown) => !!(s as { __unsavedGuard?: boolean } | null)?.__unsavedGuard;

/** The pending "drop the sentinel" timer; a guard that re-arms (autosave toggles `dirty` often) cancels it and reuses the entry. */
let pendingPop: ReturnType<typeof setTimeout> | null = null;

/**
 * A sentinel was left in history below a page the app then pushed on top of (save, then router.push). Pressing Back
 * from that page lands on the sentinel (same URL as the page before): skip it once so Back is not a dead press.
 */
let parkedHref: string | null = null;
/** `history.length` when the skip was armed: a longer history means the merchant navigated on, so the skip is stale. */
let parkedLength = 0;
/** The reload check has run for this document load (module state lives exactly as long as the document). */
let documentChecked = false;
let skipperInstalled = false;
function installSkipper() {
  if (skipperInstalled) return;
  skipperInstalled = true;
  window.addEventListener('popstate', () => {
    if (!parkedHref || hasUnsavedChanges()) return;
    if (window.location.href !== parkedHref) return;
    // One entry only: anything the merchant pushed since the skip was armed (went elsewhere, came back by a link to the same
    // URL) lengthens the history, so the skip is dropped: that later entry is a page to show, not the parked one.
    if (window.history.length !== parkedLength) {
      parkedHref = null;
      return;
    }
    parkedHref = null;
    window.history.back();
  });
}

export function useUnsavedChangesGuard(dirty: boolean): void {
  const t = useT('components.unsavedGuard');
  // Always the latest copy without re-subscribing every listener on each render.
  const copy = useRef({ object: '', consequence: '', confirmLabel: '' });
  copy.current = {
    object: t('object'),
    consequence: t('consequence'),
    confirmLabel: t('confirmLabel'),
  };

  // A reload keeps `history.state`, so a DOCUMENT can start ON a sentinel the previous load parked, while the module
  // state above is gone. If the very first guard of this document mounts clean on it, the first Back would land on the
  // same-URL entry below it and do nothing: skip it once. Only the first mount of the document counts: a later mount
  // (leave a dirty form and come back, "Undo changes" refetching) sees a sentinel of THIS load, which the normal
  // paths below already handle; arming for it would skip the merchant's own page. A dirty start is guarded normally.
  useEffect(() => {
    if (documentChecked) return;
    documentChecked = true;
    if (dirty || hasUnsavedChanges() || !isSentinel(window.history.state)) return;
    parkedHref = window.location.href;
    parkedLength = window.history.length;
    installSkipper();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const unregister = registerUnsavedGuard(() => copy.current);
    const armedHref = window.location.href;
    let leaving = false; // a confirmed Back is in flight: its popstate is ours, not the user's
    let asking = false;
    let confirmedLeave = false; // the merchant already said Leave: no second (browser) prompt for this exit

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leaving || confirmedLeave) return;
      e.preventDefault();
      e.returnValue = '';
    };

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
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
      void confirmLeaveIfDirty().then(ok => {
        asking = false;
        if (!ok) return;
        confirmedLeave = true;
        setTimeout(() => {
          confirmedLeave = false;
        }, 1000);
        // Re-fire through the app's own Link handling with the guard out of the way for this one click.
        document.removeEventListener('click', onClick, true);
        try {
          a.click();
        } finally {
          document.addEventListener('click', onClick, true);
        }
      });
    };

    // Back / swipe-back: park one sentinel entry so the first Back lands on a same-URL entry we can intercept.
    if (pendingPop) {
      clearTimeout(pendingPop);
      pendingPop = null;
    }
    parkedHref = null;
    if (!isSentinel(window.history.state)) {
      window.history.pushState(SENTINEL, '', window.location.href);
    }
    let sentinelActive = true;
    const lengthAfterArm = window.history.length;

    const park = () => {
      // Still on the same page after a confirmed Back: park a fresh sentinel so Back is guarded again.
      if (window.location.href === armedHref && !isSentinel(window.history.state)) {
        window.history.pushState(SENTINEL, '', window.location.href);
        sentinelActive = true;
      }
    };

    const onPopState = () => {
      if (leaving) {
        // Our own history.back() arrived. If the page stayed mounted (same URL), re-arm Back.
        leaving = false;
        sentinelActive = false;
        queueMicrotask(park);
        return;
      }
      if (!sentinelActive) return;
      sentinelActive = false; // the sentinel was just popped
      if (asking) return;
      asking = true;
      void confirmLeaveIfDirty().then(ok => {
        asking = false;
        if (ok) {
          leaving = true;
          window.history.back();
          // No popstate (nothing to go back to)? Do not stay "leaving" forever.
          setTimeout(() => {
            leaving = false;
          }, 1000);
        } else {
          window.history.pushState(SENTINEL, '', window.location.href);
          sentinelActive = true;
        }
      });
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      // Saved / reset while the sentinel is still parked: drop it so Back is not a dead press. Deferred, and only
      // when the URL did not change: a save followed by a navigation (the page switcher) REPLACES the sentinel
      // entry itself, and a `history.back()` fired first would land that navigation on the previous page.
      if (sentinelActive) {
        pendingPop = setTimeout(() => {
          pendingPop = null;
          // No window any more (a test environment torn down inside the 300 ms): nothing left to pop. The timer itself must
          // survive the unmount, so it is guarded here rather than cleared in the cleanup.
          if (typeof window === 'undefined') return;
          // The sentinel is being dropped (or judged below): a skip armed for it earlier must not outlive it.
          parkedHref = null;
          const skipStranded = () => {
            // A router.push landed on top of the sentinel: skip it when Back comes down to it.
            if (window.location.href === armedHref || window.history.length <= lengthAfterArm)
              return;
            parkedHref = armedHref;
            parkedLength = window.history.length;
            installSkipper();
          };
          if (window.location.href !== armedHref || !isSentinel(window.history.state))
            return skipStranded();
          // Silent: a page switch that waits for the server's answer must not be dropped by this step.
          silentHistoryBack(() => {
            if (!hasUnsavedChanges()) return skipStranded();
            // an edit in the instant before the step arrived found the sentinel still there: park it again
            if (window.location.href === armedHref && !isSentinel(window.history.state))
              window.history.pushState(SENTINEL, '', window.location.href);
          });
        }, 300);
      }
    };
  }, [dirty]);
}
