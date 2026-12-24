// @vitest-environment jsdom
/**
 * Review r7-190: the customer's store credit started at 0, so a wallet read that failed (or had not answered) left
 * Erase on with no warning, and erasing writes the credit off. Unknown must never count as zero.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet, apiPut: vi.fn(), apiPost: vi.fn(), apiFetch: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', customerKey: 'c1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/link', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('@ebda/ui', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), addToast: vi.fn() }),
  SignedNumber: () => null,
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/hooks/useFeatures', () => {
  const features = { isEnabled: () => true, isLoading: false, refresh: async () => {} };
  return { useFeatures: () => features };
});
vi.mock('@/hooks/useLoad', () => ({ useLoad: () => ({ error: null, reload: vi.fn() }) }));
vi.mock('@/lib/people', () => ({
  shownEmail: (e?: string) => e,
  useCustomerName: () => () => 'N',
}));
vi.mock('@/components/mobile/DataTable', () => ({ DataTable: () => null }));
vi.mock('./_components/EraseCustomerModal', () => ({ EraseCustomerModal: () => null }));
vi.mock('./_components/CustomerSignInCard', () => ({ CustomerSignInCard: () => null }));
vi.mock('./_components/WalletAdjustModal', () => ({ WalletAdjustModal: () => null }));

import CustomerDetailPage from './page';

const customer = {
  id: 'c1',
  isGuest: false,
  groupId: null,
  group: null,
  firstName: 'A',
  lastName: 'B',
  email: 'a@example.com',
  phone: '',
  totalSpent: 0,
  avgOrderValue: 0,
  totalRefunded: 0,
  totalOrders: 0,
  paidCount: 0,
  pendingCount: 0,
  cancelledCount: 0,
  failedCount: 0,
  refundedCount: 0,
  paymentMethods: [],
};

afterEach(cleanup);

const erase = () => screen.getByText('eraseButton').closest('button') as HTMLButtonElement;

describe('customer page: store credit that was not read is not zero', () => {
  it('while the wallet is being read Erase is off, with no error line', async () => {
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/wallet')
        ? new Promise(() => {})
        : Promise.resolve({ data: { customer, orders: [] } })
    );
    render(<CustomerDetailPage />);
    expect(await screen.findByText('balanceChecking')).toBeTruthy();
    expect(erase().disabled).toBe(true);
    expect(screen.queryByText('balanceUnknown')).toBeNull();
  });

  it('a failed wallet read leaves Erase off; after the retry a balance of 500 shows the warning', async () => {
    let wallet: unknown = { data: null, error: { code: 'X', message: 'boom', status: 500 } };
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/wallet') ? wallet : { data: { customer, orders: [] } }
    );
    render(<CustomerDetailPage />);
    expect(await screen.findByText('loadFailed')).toBeTruthy();
    expect(erase().disabled).toBe(true);
    expect(screen.getByText('balanceUnknown')).toBeTruthy();
    expect(screen.queryByText('forfeitWarning')).toBeNull();

    wallet = { data: { balance: 500, transactions: [], nextCursor: null } };
    // the privacy card's own retry (the wallet card has one too)
    const retry = screen.getByText('balanceUnknown').querySelector('button') as HTMLButtonElement;
    fireEvent.click(retry);

    expect(await screen.findByText('forfeitWarning')).toBeTruthy();
    await waitFor(() => expect(erase().disabled).toBe(false));
    expect(screen.queryByText('balanceUnknown')).toBeNull();
  });
});
