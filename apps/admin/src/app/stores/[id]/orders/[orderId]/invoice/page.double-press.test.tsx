// @vitest-environment jsdom
/** A second press on "Email invoice" while the first is still going mailed the shopper twice. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1', orderId: 'o1' }) }));
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@ebda/ui', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));
vi.mock('../../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));
const apiFetch = vi.fn((url: string) =>
  url.endsWith('/invoice/email')
    ? new Promise<Response>(() => {})
    : Promise.resolve(new Response('<p>invoice</p>'))
);
vi.mock('../../../../../../lib/api', () => ({ apiFetch: (url: string) => apiFetch(url) }));

import InvoicePage from './page';

afterEach(cleanup);

describe('emailing an invoice', () => {
  it('sends one mail for two presses', async () => {
    await act(async () => {
      render(<InvoicePage />);
    });
    const button = screen.getByRole('button', { name: 'actions.email' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(apiFetch.mock.calls.filter(([url]) => url.endsWith('/invoice/email'))).toHaveLength(1);
  });
});
