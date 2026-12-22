import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRIES_BEFORE_REOPEN, alertsLine, reportAlerts, subscribeAlertsLine } from '../push-status';

beforeEach(() => reportAlerts(false));

describe('the order alerts line', () => {
  it('says it is retrying, then after three failed tries says to reopen the app', () => {
    expect(TRIES_BEFORE_REOPEN).toBe(3);
    reportAlerts(true);
    reportAlerts(true);
    expect(alertsLine()).toBe('retrying');
    reportAlerts(true);
    expect(alertsLine()).toBe('reopen');
    reportAlerts(true);
    expect(alertsLine()).toBe('reopen');
  });

  it('goes away on a successful link, and the count starts again', () => {
    const changed = vi.fn();
    const stop = subscribeAlertsLine(changed);
    for (let i = 0; i < TRIES_BEFORE_REOPEN; i++) reportAlerts(true);
    reportAlerts(false);
    expect(alertsLine()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(3);
    reportAlerts(true);
    expect(alertsLine()).toBe('retrying');
    stop();
  });
});
