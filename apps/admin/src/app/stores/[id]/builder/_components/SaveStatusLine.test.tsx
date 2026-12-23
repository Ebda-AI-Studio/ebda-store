// @vitest-environment jsdom
/**
 * The save status and the "not live until Publish" hint must show on a phone, not only from md up (reviewer P1 on #1607: the
 * status sat in a `hidden md:block` element). jsdom has no layout, so this renders the component at a 390 px window and checks that
 * it is in the DOM, has text, and carries no bare `hidden`/`sr-only` token that would hide it at that width (only `md:`-prefixed
 * tokens apply from 768 px up).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SaveStatusLine } from './SaveStatusLine';

afterEach(cleanup);

const tokens = (el: HTMLElement) => el.className.split(/\s+/);

describe('SaveStatusLine at phone width', () => {
  it.each(['en', 'ar'])('shows the status and the hint (%s)', lang => {
    window.innerWidth = 390;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    render(
      <SaveStatusLine state="saved" text="Draft saved" hint="Not live until you press Publish." />
    );
    const status = screen.getByTestId('save-status');
    expect(status.textContent).toContain('Draft saved');
    expect(screen.getByTestId('save-status-hint').textContent).toContain('Publish');
    for (const el of [status, screen.getByTestId('save-status-hint')]) {
      const t = tokens(el);
      expect(t).not.toContain('hidden');
      expect(t).not.toContain('sr-only');
      expect(t.some(x => /^max-md:hidden$/.test(x))).toBe(false);
    }
    expect(status.getAttribute('role')).toBe('status');
  });

  // The bar is 56 px tall from lg up: the status word plus the three-line sentence did not fit and was cut at the top.
  it('beside the other controls a saved draft takes the height of the sentence only', () => {
    render(<SaveStatusLine state="saved" text="Draft saved" hint="Saved as a draft." />);
    expect(tokens(screen.getByText('Draft saved'))).toContain('md:sr-only');
    cleanup();
    render(<SaveStatusLine state="dirty" text="Unsaved changes" hint="x" />);
    expect(screen.getByText('Unsaved changes').className).not.toContain('sr-only');
  });

  it('a saved page with no newer draft shows the status alone, at every width', () => {
    render(<SaveStatusLine state="saved" text="Draft saved" />);
    expect(screen.queryByTestId('save-status-hint')).toBeNull();
    expect(screen.getByText('Draft saved').className).not.toContain('sr-only');
  });

  it('shows no hint while there are unsaved changes, but still the status', () => {
    render(<SaveStatusLine state="dirty" text="Unsaved changes" hint="x" />);
    expect(screen.getByTestId('save-status').textContent).toBe('Unsaved changes');
    expect(screen.queryByTestId('save-status-hint')).toBeNull();
  });
});
