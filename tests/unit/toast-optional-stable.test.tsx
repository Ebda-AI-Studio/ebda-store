// @vitest-environment jsdom
/**
 * A part that only raises toasts (a product card, many to a page) is not redrawn when a toast appears.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React, { memo } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { ToastProvider, useOptionalToast, useToast } from '@ebda/ui';

afterEach(cleanup);

describe('useOptionalToast', () => {
  it('raising a toast does not redraw the part that raised it', () => {
    let draws = 0;
    let raise = () => {};
    const Card = memo(function Card() {
      const toast = useOptionalToast();
      draws += 1;
      raise = () => toast?.success('Added', 'one product');
      return null;
    });
    render(
      <ToastProvider>
        <Card />
      </ToastProvider>
    );
    act(() => raise());
    expect(screen.getByText('one product')).toBeTruthy();
    expect(draws).toBe(1);
  });

  it('is undefined with no provider', () => {
    let seen: unknown = 'unset';
    function Probe() {
      seen = useOptionalToast();
      return null;
    }
    render(<Probe />);
    expect(seen).toBeUndefined();
  });
});

describe('a toast link under the text', () => {
  const show = (below?: boolean) => {
    let raise = () => {};
    function Probe() {
      const { addToast } = useToast();
      raise = () =>
        addToast({
          type: 'info',
          title: 'Sign in first',
          message: 'to save it',
          action: { label: 'Sign In', href: '/auth/login', below },
        });
      return null;
    }
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>
    );
    act(() => raise());
    const column = screen.getByText('to save it').parentElement as HTMLElement;
    return column.contains(screen.getByRole('link', { name: 'Sign In' }));
  };

  it('sits in the text column when asked to', () => {
    expect(show(true)).toBe(true);
  });

  it('stays beside the text otherwise', () => {
    expect(show()).toBe(false);
  });
});
