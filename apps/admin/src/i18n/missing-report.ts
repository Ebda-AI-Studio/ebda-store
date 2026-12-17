import * as Sentry from '@sentry/nextjs';

/**
 * A text the screen asked for and the catalogue does not hold (a namespace the route table missed, a key nobody added).
 * next-intl shows the key and, by default, only logs to the console, which nobody reads in production. This reports it, masked:
 * only the NAMESPACE name (the first segment of the key path, a developer's identifier) leaves the browser, never the key,
 * a text, the URL or the user, and each namespace is reported once per tab.
 */
const reported = new Set<string>();

const namespaceOf = (message: string): string => {
  const path = /`([^`]+)`/.exec(message)?.[1] ?? '';
  const first = path.split('.')[0] ?? '';
  return /^[A-Za-z0-9_]{1,64}$/.test(first) ? first : 'unknown';
};

export function reportMissingText(error: { code?: string; message?: string }): void {
  if (error?.code !== 'MISSING_MESSAGE') {
    // eslint-disable-next-line no-console -- next-intl's own default for errors that are not a missing text
    console.error(error); // everything else keeps next-intl's default
    return;
  }
  const ns = namespaceOf(String(error.message ?? ''));
  if (reported.has(ns)) return;
  reported.add(ns);
  try {
    Sentry.captureMessage(`admin i18n: missing text in namespace ${ns}`, {
      level: 'warning',
      tags: { i18n: 'missing-text' },
    });
  } catch {
    // reporting must never cost a screen
  }
}
