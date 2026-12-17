'use client';

import { NextIntlClientProvider } from 'next-intl';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, type ComponentProps, type ReactNode } from 'react';
import {
  I18N_VERSION,
  namespacesFor,
  routeKeyFor,
  sameOriginTarget,
  UNMATCHED_ROUTE,
} from './route-messages';
import {
  addressRefused,
  catalogueFor,
  ensureNamespaces,
  fullLoadCleared,
  fullLoadStarted,
  isWantedTarget,
  markFullLoad,
  missingNamespaces,
  prefetchNamespaces,
  setWantedTarget,
  takeFailure,
  takeFullLoadSlot,
} from './message-store';
import { logIntlError, missingTextFallback } from './missing-report';

/** No intent prefetch on a connection that is metered or slow: it must never add load where load costs the merchant. */
function connectionAllowsPrefetch(): boolean {
  const c = (
    navigator as unknown as {
      connection?: { saveData?: boolean; effectiveType?: string; type?: string };
    }
  ).connection;
  if (!c) return true;
  if (c.saveData) return false;
  if (c.effectiveType && ['slow-2g', '2g', '3g'].includes(c.effectiveType)) return false;
  return c.type !== 'cellular';
}

type Props = {
  locale: string;
  /** Only the namespaces the first page needs: the server picked them (layout.tsx). */
  messages: Record<string, unknown>;
  formats?: ComponentProps<typeof NextIntlClientProvider>['formats'];
  /** The server's config time zone (request.ts): the client provider does not inherit it. */
  timeZone?: string;
  children: ReactNode;
};

/**
 * The admin's text provider. The server sends the active language and only the namespaces the first route renders;
 * when a soft navigation reaches a screen whose namespaces have not arrived, this provider suspends (the previous
 * screen stays up inside the router's transition) until they are fetched, so a screen never renders without its texts
 * and never shows a raw key. A failed fetch (or a reply from another build) makes the browser load the target page
 * from the server, whose own texts are always complete.
 */
export function AdminIntlProvider({ locale, messages, formats, timeZone, children }: Props) {
  const pathname = usePathname() ?? '/';
  const search = useSearchParams()?.toString() ?? '';
  // On the server the page renders from exactly what the layout picked (no module state shared between requests).
  // In the browser the store is seeded with it (idempotent), so hydration reads the server's texts.
  const isServer = typeof window === 'undefined';
  const catalogue = isServer ? messages : catalogueFor(locale, messages);

  // Link intent (hover, keyboard focus, touch start): fetch the texts of the area the link opens, so the first visit to it
  // shows no wait. Adds no load: skipped on a metered or slow connection and for texts already here, one request at a time,
  // each area once, silent when it fails (see message-store.prefetchNamespaces).
  useEffect(() => {
    const onIntent = (e: Event) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      if (!connectionAllowsPrefetch()) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      prefetchNamespaces(
        routeKeyFor(url.pathname) ?? UNMATCHED_ROUTE,
        locale,
        namespacesFor(url.pathname),
        I18N_VERSION
      );
    };
    const events = ['mouseover', 'focusin', 'touchstart'] as const;
    for (const name of events)
      document.addEventListener(name, onIntent, { capture: true, passive: true });
    return () => {
      for (const name of events) document.removeEventListener(name, onIntent, { capture: true });
    };
  }, [locale]);

  if (!isServer) {
    const target = sameOriginTarget(pathname, search);
    setWantedTarget(target); // what the merchant is going to now: a late failure for another page does nothing
    const missing = missingNamespaces(locale, namespacesFor(pathname));
    if (missing.length > 0) {
      // A full page load has been started: stay suspended until the browser leaves (never fetch again meanwhile).
      // While that is running, a link waits on the flag: it renders again by itself when the flag clears (Stay, or Back).
      if (fullLoadStarted()) throw fullLoadCleared();
      // This address already had its one load and failed again: it asks for nothing more (other links work).
      if (addressRefused(target)) throw new Promise<void>(() => {});
      // The failure is handled when the fetch settles, not in render: the browser's location is only touched there.
      throw ensureNamespaces(locale, missing, I18N_VERSION).then(() => {
        if (!takeFailure(locale, missing)) return;
        // The merchant went elsewhere while this was loading: nothing to do for a page they are no longer going to.
        if (!isWantedTarget(target)) return;
        // The fetch failed (offline, a deploy in between, a reply from another build). Let the server render this page
        // with its own texts: a full load of the target is the retry, and it can never show a raw key. The address bar
        // still shows the old page while the transition is open, so the target comes from the hooks, query string
        // included: packing-slips?ids=, login?returnTo=, orders?status= must survive.
        // Take the slot first and mark the flag only when a load really starts: a refused second attempt for the same
        // address (a load already ran and the merchant stayed, or it is still running) must not block the other links.
        if (takeFullLoadSlot(target)) {
          markFullLoad();
          window.location.assign(target);
        }
      });
    }
  }

  return (
    <NextIntlClientProvider
      locale={locale}
      messages={catalogue}
      formats={formats}
      timeZone={timeZone}
      onError={isServer ? undefined : logIntlError}
      getMessageFallback={isServer ? undefined : missingTextFallback}
    >
      {children}
    </NextIntlClientProvider>
  );
}
