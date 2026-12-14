/** B4.3: the newsletter's alignment comes from headingAlign (a moment section), not a hardcoded class. */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const calls = vi.hoisted(() => ({ list: [] as unknown[][], force: null as string | null }));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', theme: {}, template: 'dahab' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({ language: 'en', isRtl: false, t: (e: string) => e }),
}));
vi.mock('../../apps/web/src/templates/shared/pack-styles', async importOriginal => {
  const real = await importOriginal<Record<string, any>>();
  return {
    ...real,
    headingAlign: (...a: unknown[]) => {
      calls.list.push(a);
      return calls.force ?? real.headingAlign(...a);
    },
  };
});

const { NewsletterSection } = await import('../../apps/web/src/builder/sections/NewsletterSection');
const settings = { heading: 'Join', headingAr: 'اشترك' } as never;

describe('NewsletterSection alignment', () => {
  it('centres through headingAlign(pack, "newsletter")', () => {
    const html = renderToStaticMarkup(<NewsletterSection settings={settings} />);
    expect(html).toContain('text-center');
    expect(calls.list.some(a => a[0] === 'dahab' && a[1] === 'newsletter')).toBe(true);
  });
  it('follows the resolver (fails if the class is hardcoded again)', () => {
    calls.force = 'start';
    const html = renderToStaticMarkup(<NewsletterSection settings={settings} />);
    calls.force = null;
    expect(html).toContain('text-start');
    expect(html).not.toContain('text-center');
  });
});
