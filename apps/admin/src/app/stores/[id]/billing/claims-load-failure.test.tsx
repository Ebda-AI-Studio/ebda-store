// @vitest-environment jsdom
/** The merchant's payment proofs that could not be read are an error with a retry, never a page without them. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@ebda/shared', async importOriginal => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../../../../../packages/shared/src/trial-end')),
}));

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../../../lib/api', () => ({
  apiGet,
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('@ebda/ui', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  SignedNumber: ({ value }: { value: number }) => <span>{value}</span>,
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  Select: () => <select />,
  Input: () => <input />,
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import StoreBillingPage from './page';

const summary = {
  plan: { code: 'free', nameEn: 'Free', nameAr: 'مجاني', subscribedPlanCode: 'free' },
  subscription: {
    status: 'active',
    currentPeriodEnd: null,
    trialEndsAt: null,
    cancelAtPeriodEnd: false,
  },
  // the page formats these; an empty object made it throw on usage.maxStorageMb.toLocaleString
  limits: {
    maxOrdersPerMonth: 100,
    platformFeeBps: 200,
    codPlatformFeeBps: 100,
    maxStorageMb: 512,
  },
  usage: { maxStorageMb: 0 },
  ordersOverLimitMonth: null,
  availablePlans: [],
  billing: {
    cardBilling: false,
    cardManagement: false,
    trialCardMode: 'no_card',
    collectionMode: 'manual_recurring',
    autoCharges: false,
    hasPaymentMethod: false,
    card: null,
    cancelAtPeriodEnd: false,
    graceUntil: null,
    nextCharge: null,
    interval: null,
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('billing: the payment proofs could not be read', () => {
  it('says so with a retry, and the retry clears it', async () => {
    let refused = true;
    apiGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/invoices')) return { data: { charges: [] }, error: null };
      if (url.endsWith('/payment-claims'))
        return refused
          ? { data: null, error: { status: 500, code: 'SERVER_ERROR', message: 'boom' } }
          : { data: { claims: [] }, error: null };
      return { data: summary, error: null };
    });
    render(<StoreBillingPage />);
    expect(await screen.findByText('boom')).toBeTruthy();

    refused = false;
    fireEvent.click(screen.getByText('defaultRetry'));
    await waitFor(() => expect(screen.queryByText('boom')).toBeNull());
  });
});
