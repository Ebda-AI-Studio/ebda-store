import * as Sentry from '@sentry/nextjs';

/**
 * A text the screen asked for and the catalogue does not hold (a namespace the route table missed, a key nobody added).
 * next-intl shows the key and, by default, only logs to the console, which nobody reads in production. This reports it:
 * the message and tag carry only the NAMESPACE name (the first segment of the key path, a developer's identifier), never the
 * key or a text; the event's request data (the page URL, query and headers), breadcrumbs and transaction name are removed from
 * this one event; each namespace is reported once per tab. The session replay that the app records on an error is not touched
 * by this.
 *
 * The namespace comes from `getMessageFallback`, which next-intl calls with the namespace and key as DATA. The error's own
 * message is not read: its wording differs between the development build of use-intl (a key path between backticks) and the
 * production build (the key path, then the locale in brackets).
 */
const reported = new Set<string>();

const namespaceOf = (namespace: string | undefined, key: string): string => {
  const first = (namespace || key).split('.')[0] ?? '';
  return /^[A-Za-z0-9_]{1,64}$/.test(first) ? first : 'unknown';
};

/** Drop what could name the page or the merchant's navigation; the namespace in the message is all this event needs. */
function stripPageData<
  E extends { request?: unknown; breadcrumbs?: unknown; transaction?: unknown },
>(event: E): E {
  delete event.request;
  delete event.breadcrumbs;
  delete event.transaction; // the SDK copies the route path (with the store id) here
  return event;
}

type IntlErrorLike = { code?: string; message?: string };

/** next-intl's own default, kept: the console line, except for a missing text in production (that one is reported instead). */
export function logIntlError(error: IntlErrorLike): void {
  if (error?.code === 'MISSING_MESSAGE' && process.env.NODE_ENV === 'production') return;
  // eslint-disable-next-line no-console -- next-intl's own default: the code and the message, never the whole object
  console.error('[admin i18n]', error?.code, error?.message);
}

/**
 * next-intl's `getMessageFallback`: reports a missing text (once per namespace) and answers what next-intl answers by default,
 * the key path, so the screen is unchanged.
 */
export function missingTextFallback({
  error,
  key,
  namespace,
}: {
  error: IntlErrorLike;
  key: string;
  namespace?: string;
}): string {
  if (error?.code === 'MISSING_MESSAGE') reportNamespace(namespaceOf(namespace, key));
  return namespace ? `${namespace}.${key}` : key;
}

function reportNamespace(ns: string): void {
  if (reported.has(ns)) return;
  reported.add(ns);
  try {
    Sentry.withScope(scope => {
      scope.addEventProcessor(stripPageData);
      Sentry.captureMessage(`admin i18n: missing text in namespace ${ns}`, {
        level: 'warning',
        tags: { i18n: 'missing-text', i18n_namespace: ns },
      });
    });
  } catch {
    // reporting must never cost a screen
  }
}
