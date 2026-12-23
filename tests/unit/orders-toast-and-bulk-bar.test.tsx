// @vitest-environment jsdom
/**
 * Two phone faults. The orders app's message sits over the order page's buttons: it needs a solid ground or their words
 * show through it. The admin's bar for chosen orders holds four things: at 390px it wraps, it does not push the page.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import React, { useEffect } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { ToastProvider, useToast } from '../../apps/orders/src/contexts/ToastContext';
import { OrdersBulkBar } from '../../apps/admin/src/app/stores/[id]/orders/_components/OrdersBulkBar';

vi.mock('../../apps/admin/src/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: React.PropsWithChildren<{ href: string }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

afterEach(cleanup);

function Say({ variant }: { variant: 'success' | 'error' | 'info' }) {
  const { notify } = useToast();
  useEffect(() => notify('hello', variant), [notify, variant]);
  return null;
}

describe('orders app messages', () => {
  it.each(['success', 'error', 'info'] as const)('%s: stands on a solid ground', async variant => {
    render(
      <ToastProvider>
        <Say variant={variant} />
      </ToastProvider>
    );
    const message = await screen.findByRole('status');
    const classes = message.className.split(/\s+/);
    expect(classes).toContain('bg-card');
    // A see-through background colour would replace the solid one.
    expect(classes.filter(c => /^bg-(success|destructive)\//.test(c))).toEqual([]);
  });
});

describe('orders app messages and the button bar', () => {
  it('stand above the bar, not over its buttons', async () => {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'toolbar');
    bar.getBoundingClientRect = () => ({ top: window.innerHeight - 200 }) as DOMRect;
    document.body.appendChild(bar);
    render(
      <ToastProvider>
        <Say variant="error" />
      </ToastProvider>
    );
    const message = await screen.findByRole('status');
    expect((message.parentElement as HTMLElement).style.bottom).toBe('208px');
    bar.remove();
  });

  it('stay at the foot of the screen when there is no bar', async () => {
    render(
      <ToastProvider>
        <Say variant="error" />
      </ToastProvider>
    );
    const message = await screen.findByRole('status');
    expect((message.parentElement as HTMLElement).style.bottom).toBe('');
  });
});

describe('admin bar for chosen orders', () => {
  it('wraps instead of widening the page', () => {
    const { container } = render(
      <OrdersBulkBar
        storeId="s"
        selectedIds={['o1']}
        selectedCount={1}
        isProcessing={false}
        onMarkPaid={() => {}}
        onClearSelection={() => {}}
      />
    );
    expect((container.firstChild as HTMLElement).classList.contains('flex-wrap')).toBe(true);
  });
});
