// @vitest-environment jsdom
/** After ordering: a guest without an email can keep the order link, sees what the shop does next and how to reach it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { h } = vi.hoisted(() => ({
  h: { store: {} as Record<string, string>, writeText: vi.fn() },
}));
vi.mock('@ebda/ui', () => ({
  Button: ({
    variant: _v,
    ...p
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => <button {...p} />,
}));
vi.mock('../../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: h.store }),
  useStoreUrl: () => (p: string) => `/en${p}`,
}));
vi.mock('../../../lib/api', () => ({ api: {} }));

import { WhatHappensNext } from './WhatHappensNext';

beforeEach(() => {
  h.store = {};
  h.writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: h.writeText },
  });
});
afterEach(cleanup);

describe('WhatHappensNext', () => {
  it('copies the full order link of the host the shopper is on', async () => {
    render(<WhatHappensNext paymentState="cod" statusToken="a.b.c" />);
    fireEvent.click(screen.getByText('Copy order link'));
    await screen.findByText('Link copied');
    expect(h.writeText).toHaveBeenCalledWith(`${window.location.origin}/en/o/a.b.c`);
  });

  it('says so when the browser refuses to copy', async () => {
    h.writeText.mockRejectedValue(new Error('denied'));
    render(<WhatHappensNext paymentState="cod" statusToken="a.b.c" />);
    fireEvent.click(screen.getByText('Copy order link'));
    expect(await screen.findByText(/The link was not copied/)).toBeTruthy();
    expect(screen.queryByText('Link copied')).toBeNull();
  });

  it('shows only the contact details the shop has', () => {
    const { rerender } = render(<WhatHappensNext paymentState="cod" statusToken={null} />);
    expect(screen.queryByText('Call the shop')).toBeNull();
    h.store = { phone: '01000000001' };
    rerender(<WhatHappensNext paymentState="paid" statusToken={null} />);
    expect(screen.getByText('Call the shop').getAttribute('href')).toBe('tel:01000000001');
  });

  it('an unpaid order waits for the payment first; a failed one promises nothing', () => {
    const { rerender } = render(<WhatHappensNext paymentState="awaiting" statusToken={null} />);
    expect(screen.getAllByRole('listitem')[0]?.textContent).toBe(
      'First, your payment has to be confirmed.'
    );
    rerender(<WhatHappensNext paymentState="failed" statusToken="a.b.c" />);
    expect(screen.queryByTestId('what-happens-next')).toBeNull();
  });
});
