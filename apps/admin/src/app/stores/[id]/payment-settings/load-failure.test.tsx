// @vitest-environment jsdom
/** Payment settings whose load failed offer no switch and no save; a saved instalment estimate is shown. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet, apiPost, apiPut } from '../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: vi.fn() }),
}));
vi.mock('../../../../lib/provider-self-activation', () => ({ selfActivateProvider: vi.fn() }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/ProviderCard', () => ({ ProviderCard: () => <input /> }));
vi.mock('./_components/GatewayConnectCard', () => ({ GatewayConnectCard: () => null }));
vi.mock('./_components/ActiveMethodsStrip', () => ({ ActiveMethodsStrip: () => null }));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));

import PaymentSettingsPage from './page';
import { InstalmentsCard } from './_components/InstalmentsCard';
import { GoldPaymentPolicyCard } from '../gold-rates/_components/GoldPaymentPolicyCard';

const failed = () =>
  Promise.resolve({ data: null, error: { code: 'SERVER_ERROR', message: 'boom', status: 500 } });
const ok = () => Promise.resolve({ data: { storeConfigs: [], store: {} }, error: null });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('payment settings: a failed load', () => {
  it.each([
    ['payment page', () => <PaymentSettingsPage />, 'boom'],
    [
      'instalments card',
      () => <InstalmentsCard storeId="s1" />,
      ar.paymentSettings.instalments.loadFailed,
    ],
    ['gold deferred payment', () => <GoldPaymentPolicyCard storeId="s1" canEdit />, 'boom'],
  ])('%s: error and retry, nothing to save, then the form', async (_name, view, message) => {
    vi.mocked(apiGet).mockImplementation(failed as never);
    const { container } = render(view());
    expect(await screen.findByText(message)).toBeTruthy();
    expect(container.querySelector('input')).toBeNull();
    expect(apiPut).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();

    vi.mocked(apiGet).mockImplementation(ok as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    await waitFor(() => expect(container.querySelector('input')).not.toBeNull());
    expect(screen.queryByText(message)).toBeNull();
  });

  it('shows the instalment estimate the store holds', async () => {
    const instalments = { enabled: true, months: 18, markupPct: 0, providerEn: 'Valu' };
    vi.mocked(apiGet).mockResolvedValue({
      data: { store: { settings: { instalments } } },
      error: null,
    } as never);
    render(<InstalmentsCard storeId="s1" />);
    expect(await screen.findByDisplayValue('18')).toBeTruthy();
    expect(screen.getByDisplayValue('Valu')).toBeTruthy();
  });
});
