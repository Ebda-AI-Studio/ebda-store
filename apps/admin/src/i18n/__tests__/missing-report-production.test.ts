// Review of #1534 (third, finding 1): the report must name the namespace in the PRODUCTION build of use-intl, whose error message
// has no backticks (`orders.title (ar)`). The tests run the real production files of the locked version, not a copy of its wording.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { logIntlError, missingTextFallback } from '../missing-report';

const sentry = vi.hoisted(() => ({
  captureMessage: vi.fn(),
  withScope: (fn: (scope: { addEventProcessor: () => void }) => void) =>
    fn({ addEventProcessor: () => {} }),
}));
vi.mock('@sentry/nextjs', () => sentry);

const PRODUCTION_CORE = join(
  __dirname,
  '../../../../../node_modules/use-intl/dist/esm/production/core.js'
);

async function productionTranslator(namespace?: string) {
  const core = (await import(/* @vite-ignore */ PRODUCTION_CORE)) as {
    createTranslator: (c: Record<string, unknown>) => (key: string) => string;
  };
  const seen: Array<{ code?: string; message?: string }> = [];
  const t = core.createTranslator({
    locale: 'ar',
    messages: { billing: { title: 'x' } },
    namespace,
    onError: (e: { code?: string; message?: string }) => void seen.push(e),
    getMessageFallback: missingTextFallback,
  });
  return { t, seen };
}

describe('a missing text in the production build of use-intl', () => {
  it('is the production message shape: no backticks, so the message cannot be what names the namespace', async () => {
    const { t, seen } = await productionTranslator();
    expect(t('orders.title')).toBe('orders.title'); // the screen shows the key, as before
    expect(seen[0]?.code).toBe('MISSING_MESSAGE');
    expect(seen[0]?.message).toContain('orders.title');
    expect(seen[0]?.message).not.toContain('`');
  });

  it('reports two different namespaces as two events with the right names (not "unknown" once)', async () => {
    sentry.captureMessage.mockClear();
    const { t } = await productionTranslator();
    t('prodOrders.title');
    t('prodBilling.title');
    t('prodBilling.other'); // same namespace again: not a second event
    const names = sentry.captureMessage.mock.calls.map(c => String(c[0]));
    expect(names).toEqual([
      'admin i18n: missing text in namespace prodOrders',
      'admin i18n: missing text in namespace prodBilling',
    ]);
    expect(sentry.captureMessage.mock.calls.map(c => (c[1] as { tags: object }).tags)).toEqual([
      { i18n: 'missing-text', i18n_namespace: 'prodOrders' },
      { i18n: 'missing-text', i18n_namespace: 'prodBilling' },
    ]);
  });

  it('reads the namespace from the translator too (useT("prodNs") with a missing key)', async () => {
    sentry.captureMessage.mockClear();
    const { t } = await productionTranslator('prodNs');
    expect(t('title')).toBe('prodNs.title');
    expect(sentry.captureMessage.mock.calls.map(c => String(c[0]))).toEqual([
      'admin i18n: missing text in namespace prodNs',
    ]);
  });

  it('keeps the console quiet in production for a missing text, and logs it outside', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = { code: 'MISSING_MESSAGE', message: 'consoleNs.title (ar)' };
    logIntlError(err);
    expect(spy).toHaveBeenCalledWith('[admin i18n]', err.code, err.message);
    spy.mockClear();
    vi.stubEnv('NODE_ENV', 'production');
    try {
      logIntlError(err);
      expect(spy).not.toHaveBeenCalled();
      logIntlError({ code: 'FORMATTING_ERROR', message: 'bad' }); // other errors still logged
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      spy.mockRestore();
    }
  });
});
