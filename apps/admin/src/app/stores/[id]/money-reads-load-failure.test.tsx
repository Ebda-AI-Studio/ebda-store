// @vitest-environment jsdom
/** A money screen whose read failed says so and offers a retry; it never shows an empty list or hides a choice in silence. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: vi.fn() }),
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/FormFooter', () => ({ FormFooter: () => null }));
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiFetch: vi.fn(),
  getApiUrl: () => '',
  localizedApiMessage: () => '',
}));

import NewExpensePage from './finance/expenses/new/page';
import NewJournalEntryPage from './finance/journal/new/page';
import NewPayoutPage from './finance/payouts/new/page';
import { ToastProvider } from '@ebda/ui';
import { OrderEtaCard } from './orders/[orderId]/_components/OrderEtaCard';

const account = (code: string, nameEn: string) => ({
  id: code,
  code,
  nameEn,
  nameAr: null,
  type: 'asset',
  isActive: true,
  children: [],
});
const tree = {
  assets: [account('1000', 'Cash in hand')],
  liabilities: [],
  equity: [],
  revenue: [],
  expenses: [],
};
const answer = (url: string) => {
  if (url.endsWith('/finance/accounts')) return tree;
  if (url.endsWith('/my-features')) return { features: {} };
  if (url.endsWith('/eta')) return { receipts: [] };
  return [];
};

/** Every read ending in `refused` fails until `heal()`. */
function refuse(refused: string) {
  let broken = true;
  vi.mocked(apiGet).mockImplementation((async (url: string) =>
    broken && url.endsWith(refused)
      ? { data: null, error: { code: 'SERVER_ERROR', message: 'boom', status: 500 } }
      : { data: answer(url), error: null }) as never);
  return () => {
    broken = false;
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('money screens: a failed read', () => {
  it.each([
    ['new expense, accounts', '/finance/accounts', () => <NewExpensePage />],
    ['new expense, suppliers', '/suppliers', () => <NewExpensePage />],
    ['new expense, currencies', '/my-features', () => <NewExpensePage />],
    ['new journal entry', '/finance/accounts', () => <NewJournalEntryPage />],
    ['new payout', '/finance/accounts', () => <NewPayoutPage />],
    ['order e-receipt', '/eta', () => <OrderEtaCard storeId="s1" orderId="o1" />],
  ])('%s: says so with a retry, and the retry clears it', async (_name, url, view) => {
    const heal = refuse(url);
    render(<ToastProvider>{view()}</ToastProvider>);
    expect(await screen.findByText('boom')).toBeTruthy();

    heal();
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    await waitFor(() => expect(screen.queryByText('boom')).toBeNull());
  });
});
