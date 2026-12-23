// @vitest-environment jsdom
// @repo-wide-guard
/**
 * A message must show above any open window (row 4315). jsdom draws nothing, so this checks WHERE the region is
 * put; tests/builder-e2e/builder.e2e.ts clicks a message over a real dialog.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider, useToast } from '@ebda/ui';
import { ToastAboveWindows } from '../ToastAboveWindows';

// jsdom has no showModal and answers false to `:modal`: here an open dialog is modal unless it says otherwise
const matches = Element.prototype.matches;
beforeEach(() => {
  Element.prototype.matches = function (selector: string) {
    if (selector === ':modal')
      return this.hasAttribute('open') && !this.hasAttribute('data-not-modal');
    return matches.call(this, selector);
  };
});
afterEach(() => {
  cleanup();
  Element.prototype.matches = matches;
});

let toast: ReturnType<typeof useToast>;
function Raise() {
  toast = useToast();
  return null;
}
const page = (
  open: { gallery?: boolean; confirm?: boolean; sheet?: boolean },
  onClick = vi.fn()
) => (
  <ToastProvider regionWrapper={ToastAboveWindows}>
    <Raise />
    {open.confirm && (
      <dialog open data-testid="confirm">
        sure?
      </dialog>
    )}
    {open.gallery && (
      <dialog open data-testid="gallery" onClick={onClick}>
        looks
      </dialog>
    )}
    {open.sheet && (
      <div style={{ position: 'fixed', zIndex: 50 }} onClick={onClick}>
        <div role="dialog" aria-modal="true" data-testid="sheet">
          sheet
        </div>
      </div>
    )}
  </ToastProvider>
);
const host = () => document.querySelector('[data-toast-region]')!.parentElement!;
const inside = (id: string) =>
  waitFor(() => expect(host().parentElement).toBe(screen.getByTestId(id)));

describe('messages above windows', () => {
  it('moves into an open native dialog and back when it closes, keeping the message', async () => {
    const view = render(page({}));
    expect(host().parentElement).toBe(document.body);
    view.rerender(page({ gallery: true }));
    await inside('gallery');
    act(() => toast.error('Could not show that look'));
    view.rerender(page({}));
    await waitFor(() => expect(host().parentElement).toBe(document.body));
    expect(screen.getByRole('alert').textContent).toContain('Could not show that look');
  });

  it('takes the dialog opened last, even when it stands earlier in the page', async () => {
    const view = render(page({ gallery: true }));
    await inside('gallery');
    view.rerender(page({ gallery: true, confirm: true }));
    await inside('confirm');
  });

  it('a dialog that is open but not modal does not take the message', async () => {
    render(
      <ToastProvider regionWrapper={ToastAboveWindows}>
        <dialog open data-not-modal="">
          a hint
        </dialog>
      </ToastProvider>
    );
    await waitFor(() => expect(host().parentElement).toBe(document.body));
  });

  it('moves into an aria-modal window too', async () => {
    render(page({ sheet: true }));
    await inside('sheet');
  });

  it('closing a message is not a click on the window it is in', async () => {
    const onClick = vi.fn();
    render(page({ gallery: true }, onClick));
    await inside('gallery');
    act(() => toast.success('Saved'));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.queryByText('Saved')).toBeNull();
  });
});

describe('guard: every admin message region goes above windows', () => {
  const src = resolve(process.cwd(), 'apps/admin/src');
  const sources = (readdirSync(src, { recursive: true }) as string[]).filter(
    f => f.endsWith('.tsx') && !/\.test\.|__tests__/.test(f)
  );

  it('no <ToastProvider> in the admin goes without the wrapper', () => {
    const bare: string[] = [];
    let seen = 0;
    for (const file of sources) {
      for (const tag of readFileSync(join(src, file), 'utf8').match(/<ToastProvider\b[^>]*>/g) ??
        []) {
        seen++;
        if (!tag.includes('regionWrapper={ToastAboveWindows}')) bare.push(file);
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(bare).toEqual([]);
  });

  // jsdom runs no animation, so this reads the declaration
  it('the dialog entrance holds no transform once it ends', () => {
    const css = readFileSync(join(src, 'styles/globals.css'), 'utf8');
    expect(css.match(/animation: editor-dialog-in[^;]*;/g)).toEqual([
      'animation: editor-dialog-in var(--dur-base) var(--ease-out) backwards;',
    ]);
  });
});
