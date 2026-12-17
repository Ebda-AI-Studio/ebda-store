'use client';

import { NextIntlClientProvider } from 'next-intl';
import { usePathname } from 'next/navigation';
import type { ComponentProps, ReactNode } from 'react';
import { I18N_VERSION, namespacesFor } from './route-messages';
import { catalogueFor, ensureNamespaces, missingNamespaces, takeFailure } from './message-store';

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
 * and never shows a raw key. A failed fetch throws into the route's error boundary instead of showing keys.
 */
export function AdminIntlProvider({ locale, messages, formats, timeZone, children }: Props) {
  const pathname = usePathname() ?? '/';
  // On the server the page renders from exactly what the layout picked (no module state shared between requests).
  // In the browser the store is seeded with it (idempotent), so hydration reads the server's texts.
  const isServer = typeof window === 'undefined';
  const catalogue = isServer ? messages : catalogueFor(locale, messages);
  if (!isServer) {
    const missing = missingNamespaces(locale, namespacesFor(pathname));
    if (missing.length > 0) {
      if (takeFailure(locale, missing)) {
        // The fetch failed (offline, a deploy in between). Let the server render this page with its own texts: a full
        // load of the target URL is the retry, and it can never show a raw key. The render stays suspended meanwhile.
        // (The address bar still shows the old page while the transition is open, so the target is `pathname`.)
        window.location.assign(pathname);
        throw new Promise<void>(() => {});
      }
      throw ensureNamespaces(locale, missing, I18N_VERSION);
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
