'use client';

import { NextIntlClientProvider } from 'next-intl';
import { usePathname, useSearchParams } from 'next/navigation';
import type { ComponentProps, ReactNode } from 'react';
import { I18N_VERSION, namespacesFor, sameOriginTarget } from './route-messages';
import {
  catalogueFor,
  ensureNamespaces,
  fullLoadStarted,
  markFullLoad,
  missingNamespaces,
  takeFailure,
} from './message-store';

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
  if (!isServer) {
    const missing = missingNamespaces(locale, namespacesFor(pathname));
    if (missing.length > 0) {
      // A full page load has been started: stay suspended until the browser leaves (never fetch again meanwhile).
      if (fullLoadStarted()) throw new Promise<void>(() => {});
      const target = sameOriginTarget(pathname, search);
      // The failure is handled when the fetch settles, not in render: the browser's location is only touched there.
      throw ensureNamespaces(locale, missing, I18N_VERSION).then(() => {
        if (!takeFailure(locale, missing)) return;
        // The fetch failed (offline, a deploy in between, a reply from another build). Let the server render this page
        // with its own texts: a full load of the target is the retry, and it can never show a raw key. The address bar
        // still shows the old page while the transition is open, so the target comes from the hooks, query string
        // included: packing-slips?ids=, login?returnTo=, orders?status= must survive.
        markFullLoad();
        window.location.assign(target);
      });
    }
  }

  return (
    <NextIntlClientProvider
      locale={locale}
      messages={catalogue}
      formats={formats}
      timeZone={timeZone}
    >
      {children}
    </NextIntlClientProvider>
  );
}
