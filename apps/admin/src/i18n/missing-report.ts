import * as Sentry from '@sentry/nextjs';

/**
 * A text the screen asked for and the catalogue does not hold (a namespace the route table missed, a key nobody added).
 * next-intl shows the key and, by default, only logs to the console, which nobody reads in production. This reports it:
 * the message and tag carry only the NAMESPACE name (the first segment of the key path, a developer's identifier), never the
 * key or a text; the event's request data (the page URL, query and headers) and breadcrumbs are removed from this one event;
 * each namespace is reported once per tab. The session replay that the app records on an error is not touched by this.
 */
const reported = new Set<string>();

const namespaceOf = (message: string): string => {
  const path = /`([^`]+)`/.exec(message)?.[1] ?? '';
  const first = path.split('.')[0] ?? '';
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

function logToConsole(error: { code?: string; message?: string }): void {
  // eslint-disable-next-line no-console -- next-intl's own default: the code and the message, never the whole object
  console.error('[admin i18n]', error?.code, error?.message);
}

export function reportMissingText(error: { code?: string; message?: string }): void {
  if (error?.code !== 'MISSING_MESSAGE') {
    logToConsole(error); // next-intl's own default for errors that are not a missing text
    return;
  }
  // a developer without a DSN keeps next-intl's console error; production keeps the console quiet
  if (process.env.NODE_ENV !== 'production') logToConsole(error);
  const ns = namespaceOf(String(error.message ?? ''));
  if (reported.has(ns)) return;
  reported.add(ns);
  try {
    Sentry.withScope(scope => {
      scope.addEventProcessor(stripPageData);
      Sentry.captureMessage(`admin i18n: missing text in namespace ${ns}`, {
        level: 'warning',
        tags: { i18n: 'missing-text' },
      });
    });
  } catch {
    // reporting must never cost a screen
  }
}
