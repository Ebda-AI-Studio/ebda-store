// @vitest-environment jsdom
/**
 * IA-03 / IA-06 (W4): toasts were mint green with a 16px radius (a hue in none of the looks) and
 * could not offer an action, so removing a cart line had no undo. Toasts now draw on the theme
 * tokens and the store radius, and take an optional action button.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { useEffect } from 'react';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';
import { ToastProvider, useToast } from './index';

afterEach(cleanup);

it('the same plain message is shown once, however often it is said; another message still shows', () => {
  function Limit() {
    const { info } = useToast();
    return (
      <>
        <button onClick={() => info('Limit reached', 'Up to 10')}>more</button>
        <button onClick={() => info('Limit reached', 'Sold out')}>other</button>
      </>
    );
  }
  render(
    <ToastProvider>
      <Limit />
    </ToastProvider>
  );
  for (let i = 0; i < 6; i++) fireEvent.click(screen.getByText('more'));
  expect(screen.getAllByText('Up to 10')).toHaveLength(1);
  fireEvent.click(screen.getByText('other'));
  expect(screen.getAllByText('Limit reached')).toHaveLength(2);
});

function Fire({ onUndo }: { onUndo?: () => void }) {
  const toast = useToast();
  useEffect(() => {
    toast.addToast({
      type: 'success',
      title: 'تمت إزالة عباية كتان',
      action: onUndo ? { label: 'تراجع', onClick: onUndo } : undefined,
    });
  }, []);
  return null;
}

describe('Toast', () => {
  it('no palette hues, the store radius', () => {
    const { container } = render(
      <ToastProvider>
        <Fire />
      </ToastProvider>
    );
    const html = container.ownerDocument.body.innerHTML;
    expect(html).not.toMatch(/(?:bg|text|border)-(?:green|red|yellow|blue)-\d/);
    expect(screen.getByRole('status').className).toContain('rounded-[var(--radius,0.75rem)]');
  });
  it('an action button runs its handler and closes the toast', () => {
    const undo = vi.fn();
    render(
      <ToastProvider>
        <Fire onUndo={undo} />
      </ToastProvider>
    );
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'تراجع' }));
    });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// a11y re-audit (stop4 probe, rule (d)): the toast's close button measured 16x16 and was named
// "Dismiss notification" in English on Arabic pages. It is a 44px target named by the provider.
describe('Toast close', () => {
  it('is a 44px box, named in the page language', () => {
    render(
      <ToastProvider dismissLabel="إغلاق الإشعار">
        <Fire />
      </ToastProvider>
    );
    const close = screen.getByRole('button', { name: 'إغلاق الإشعار' });
    expect(close.className).toMatch(/\bh-11\b/);
    expect(close.className).toMatch(/\bw-11\b/);
  });
});

describe('Toast a11y and links (QA-CART-UX-1)', () => {
  function Fire2({ type }: { type: 'success' | 'error' }) {
    const toast = useToast();
    useEffect(() => {
      toast.addToast({
        type,
        title: 'اتضاف للسلة',
        action: { label: 'شوف السلة', href: '/ar/cart' },
      });
    }, []);
    return null;
  }

  it('a confirmation is a polite status, a failure is an alert', () => {
    render(
      <ToastProvider>
        <Fire2 type="success" />
      </ToastProvider>
    );
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    render(
      <ToastProvider>
        <Fire2 type="error" />
      </ToastProvider>
    );
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('an action with an href is a real link to the cart', () => {
    render(
      <ToastProvider>
        <Fire2 type="success" />
      </ToastProvider>
    );
    const link = screen.getByRole('link', { name: 'شوف السلة' });
    expect(link.getAttribute('href')).toBe('/ar/cart');
  });

  it('a busy link is no link: the other word stands in the SAME grid cell, and the box does not change when it works', () => {
    let api!: ReturnType<typeof useToast>;
    function Grab3() {
      api = useToast();
      return null;
    }
    const { container } = render(
      <ToastProvider>
        <Grab3 />
      </ToastProvider>
    );
    const action = { label: 'View cart', busyLabel: 'Adding…', href: '/cart' };
    let id = '';
    act(() => {
      id = api.addToast({
        type: 'success',
        title: 'x',
        duration: 0,
        action: { ...action, busy: true },
      });
    });
    const cells = () =>
      [...container.ownerDocument.querySelector('[data-toast-action]')!.children].map(e => ({
        text: e.textContent,
        hidden: e.className.split(/\s+/).includes('invisible'),
        sameCell:
          /\bcol-start-1 row-start-1\b/.test(e.className) && /\bmin-h-11\b/.test(e.className),
      }));
    expect(screen.queryByRole('link')).toBeNull();
    expect(cells()).toEqual([
      { text: 'Adding…', hidden: false, sameCell: true },
      { text: 'View cart', hidden: true, sameCell: true },
    ]);
    act(() => api.updateToast(id, { action: { ...action, busy: false } }));
    expect(screen.getByRole('link', { name: 'View cart' }).getAttribute('href')).toBe('/cart');
    expect(cells()).toEqual([
      { text: 'Adding…', hidden: true, sameCell: true },
      { text: 'View cart', hidden: false, sameCell: true },
    ]);
  });

  it('replaceToast puts the error in the place of the confirmation, also when that was closed', () => {
    let api!: ReturnType<typeof useToast>;
    function Grab4() {
      api = useToast();
      return null;
    }
    render(
      <ToastProvider>
        <Grab4 />
      </ToastProvider>
    );
    let first = '';
    act(() => {
      first = api.addToast({ type: 'success', title: 'one' });
      api.addToast({ type: 'success', title: 'two' });
    });
    act(() => void api.replaceToast(first, { type: 'error', title: 'failed' }));
    expect(api.toasts.map(t => t.title)).toEqual(['failed', 'two']);
    act(() => api.removeToast(api.toasts[0]!.id));
    act(() => api.updateToast(first, { duration: 1 })); // closed: stays closed
    expect(api.toasts.map(t => t.title)).toEqual(['two']);
    act(() => void api.replaceToast(first, { type: 'error', title: 'late' }));
    expect(screen.getByRole('alert').textContent).toContain('late');
  });

  it('addToast returns the id so a caller can retract the toast; logical end position for RTL', () => {
    let api!: ReturnType<typeof useToast>;
    function Grab2() {
      api = useToast();
      return null;
    }
    const { container } = render(
      <ToastProvider>
        <Grab2 />
      </ToastProvider>
    );
    let id = '';
    act(() => {
      id = api.addToast({ type: 'success', title: 'x' });
    });
    expect(id).toMatch(/^toast-/);
    expect(screen.getByRole('status')).toBeTruthy();
    act(() => api.removeToast(id));
    expect(screen.queryByRole('status')).toBeNull();
    const region = container.ownerDocument.querySelector('[data-toast-region]')!;
    expect(region.className).toContain('end-4');
    expect(region.className).not.toContain('right-4');
  });
});
