/**
 * Whether this phone should get order alerts and does not. Written by OneSignalInit, read by the line under the header.
 * No SDK import here: the headers are in the first-load bundle and react-onesignal stays out of it.
 */
export type AlertsLine = 'retrying' | 'reopen' | null;

/** After this many failed tries in a row "we're trying again" may be untrue: the line says to reopen the app instead. */
export const TRIES_BEFORE_REOPEN = 3;

let line: AlertsLine = null;
let failed = 0;
const listeners = new Set<() => void>();

/** The result of one try: `off` means the phone should get alerts and does not. A success removes the line. */
export function reportAlerts(off: boolean): void {
  failed = off ? failed + 1 : 0;
  const next: AlertsLine = !off ? null : failed < TRIES_BEFORE_REOPEN ? 'retrying' : 'reopen';
  if (next === line) return;
  line = next;
  listeners.forEach(listener => listener());
}

export function alertsLine(): AlertsLine {
  return line;
}

export function subscribeAlertsLine(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
