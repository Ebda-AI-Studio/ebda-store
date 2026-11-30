// @vitest-environment jsdom
/* eslint-disable @next/next/no-html-link-for-pages -- the guard intercepts plain anchors; Link renders one */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
const requestConfirm = vi.fn();
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: (o: unknown) => requestConfirm(o) }));

import { useUnsavedChangesGuard } from '../useUnsavedChangesGuard';

function Probe({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return (
    <div>
      <a href="/stores/s1/products" data-testid="other">
        other page
      </a>
      <a href={window.location.pathname + '#top'} data-testid="same">
        same page
      </a>
    </div>
  );
}

const flush = () => new Promise(r => setTimeout(r, 0));

describe('useUnsavedChangesGuard', () => {
  let clicked: string[];
  beforeEach(() => {
    requestConfirm.mockReset();
    clicked = [];
    // jsdom does not navigate; record a click that was let through.
    document.addEventListener('click', e => {
      if (e.defaultPrevented) return;
      const a = (e.target as Element).closest('a');
      if (a) {
        clicked.push(a.getAttribute('href') ?? '');
        e.preventDefault(); // stop jsdom "not implemented: navigation"
      }
    });
  });
  afterEach(() => cleanup());

  it('asks the browser prompt on tab close only while dirty', () => {
    const { rerender } = render(<Probe dirty />);
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    rerender(<Probe dirty={false} />);
    const cleanEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);
  });

  it('blocks an in-app link while dirty, and stays when the merchant declines', async () => {
    requestConfirm.mockResolvedValue(false);
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('other'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(clicked).toEqual([]);
  });

  it('lets the link through after the merchant confirms leaving', async () => {
    requestConfirm.mockResolvedValue(true);
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('other'));
    await flush();
    expect(clicked).toEqual(['/stores/s1/products']);
  });

  it('does not interfere when the form is clean', () => {
    const { getByTestId } = render(<Probe dirty={false} />);
    fireEvent.click(getByTestId('other'));
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(clicked).toEqual(['/stores/s1/products']);
  });

  it('ignores a same-page hash link', () => {
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('same'));
    expect(requestConfirm).not.toHaveBeenCalled();
  });
});
