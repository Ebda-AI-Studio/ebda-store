// @vitest-environment jsdom
/**
 * Builder canvas: the pending theme patch paints the canvas, and when the patch goes away again (Undo of the first one-click
 * choice after a publish: no pending theme at all) the canvas must go back to the committed theme. Every variable the patch
 * set that the committed theme does not set (colours, fonts, corners, density) is cleared, not only the colours (#1524 review).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { DEFAULT_THEME, themeToCssVars } from '@ebda/shared';
import { PreviewThemeOverride, StoreProvider, type StoreData } from './StoreContext';

const store: StoreData = {
  id: 'demo', // no layout fetch
  name: 'Demo Shop',
  slug: 'demo-shop',
  status: 'active',
  currency: 'EGP',
  timezone: 'Africa/Cairo',
  template: 'qamar',
  theme: DEFAULT_THEME,
  socialLinks: {},
};

const PATCH = {
  backgroundColor: '#112233',
  primaryColor: '#c9a24b',
  foregroundColor: '#f5efe0',
  fontFamily: 'serif',
  borderRadius: 'xl',
} as Record<string, unknown>;

const root = () => document.documentElement;
const flush = () => act(async () => void (await Promise.resolve()));

function mount(theme: Record<string, unknown> | undefined) {
  return (
    <StoreProvider initialStore={store}>
      <PreviewThemeOverride theme={theme}>
        <div />
      </PreviewThemeOverride>
    </StoreProvider>
  );
}

beforeEach(() => root().removeAttribute('style'));
afterEach(cleanup);

describe('PreviewThemeOverride: the patch goes away', () => {
  const committed = themeToCssVars(DEFAULT_THEME, undefined);
  const patched = themeToCssVars({ ...DEFAULT_THEME, ...PATCH } as never, undefined);
  const changed = Object.keys(patched).filter(k => patched[k] !== committed[k]);
  const onlyPatch = Object.keys(patched).filter(k => !(k in committed));

  it('the patch changes something the test can see', () => {
    expect(changed.length).toBeGreaterThan(0);
  });

  it('patch -> no patch: the canvas variables go back to the committed theme (and Redo paints them again)', async () => {
    const { rerender } = render(mount(undefined));
    await flush();
    const before = Object.fromEntries(changed.map(k => [k, root().style.getPropertyValue(k)]));

    rerender(mount(PATCH));
    await flush();
    for (const k of changed) expect(root().style.getPropertyValue(k)).toBe(patched[k]);

    rerender(mount(undefined)); // Undo of the first choice: no pending theme at all
    await flush();
    for (const k of changed) expect(root().style.getPropertyValue(k), k).toBe(before[k]);
    for (const k of onlyPatch) expect(root().style.getPropertyValue(k), k).toBe('');

    rerender(mount(PATCH)); // Redo
    await flush();
    for (const k of changed) expect(root().style.getPropertyValue(k)).toBe(patched[k]);
  });

  it('a smaller patch clears what only the bigger one set', async () => {
    const { rerender } = render(mount({ ...PATCH }));
    await flush();
    const small = { backgroundColor: '#112233' };
    const smallVars = themeToCssVars({ ...DEFAULT_THEME, ...small } as never, undefined);
    rerender(mount(small));
    await flush();
    for (const k of Object.keys(patched)) {
      if (!(k in committed) && !(k in smallVars))
        expect(root().style.getPropertyValue(k), k).toBe('');
    }
    expect(root().style.getPropertyValue('--background')).toBe(smallVars['--background']);
  });

  it('with no override ever painted, nothing is touched (live shoppers)', async () => {
    root().style.setProperty('--shopper-var', 'x');
    render(mount(undefined));
    await flush();
    expect(root().style.getPropertyValue('--shopper-var')).toBe('x');
    for (const k of Object.keys(committed))
      expect(root().style.getPropertyValue(k)).toBe(committed[k]);
  });
});
