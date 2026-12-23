// @vitest-environment jsdom
/** The top strip's switch: the settings are read again and the reason it did not turn on stays on screen. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiGet } from '../../../../lib/api';
import { selfActivateProvider } from '../../../../lib/provider-self-activation';
import { ConfirmHost } from '@/hooks/useConfirm';

const t = (k: string) => k;
vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: vi.fn() }),
}));
vi.mock('../../../../lib/provider-self-activation', () => ({ selfActivateProvider: vi.fn() }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/ProviderCard', () => ({ ProviderCard: () => null }));
vi.mock('./_components/GatewayConnectCard', () => ({ GatewayConnectCard: () => null }));
vi.mock('./_components/ActiveMethodsStrip', () => ({
  ActiveMethodsStrip: ({ rows }: { rows: { id: string; onToggle: (on: boolean) => void }[] }) => (
    <>
      {rows.map(r => (
        <button key={r.id} type="button" onClick={() => r.onToggle(true)}>
          {r.id}
        </button>
      ))}
    </>
  ),
}));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));

import PaymentSettingsPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const storeConfigs = [
  { provider: 'kashier', connectionTestCurrent: true, connectionTest: { ok: true } },
];
const loaded = () =>
  vi.mocked(apiGet).mockResolvedValue({ data: { storeConfigs }, error: null } as never);

/** The strip's own read of the settings. Other cards on the page read their own endpoints through the same apiGet. */
const settingsReads = () =>
  vi
    .mocked(apiGet)
    .mock.calls.filter(([url]) => String(url).includes('/api/v1/payment-settings/store/')).length;

describe('payment settings strip', () => {
  it('keeps the refusal on screen after reading the settings again', async () => {
    loaded();
    vi.mocked(selfActivateProvider).mockResolvedValue({
      status: 'error',
      code: 'X',
      message: 'boom',
    });
    render(<PaymentSettingsPage />);
    fireEvent.click(await screen.findByText('kashier'));
    await waitFor(() => expect(settingsReads()).toBe(2));
    expect(await screen.findByText('boom')).toBeTruthy();
  });

  it('a slow turn-on keeps the window busy until the settings are read again', async () => {
    loaded();
    let answer!: () => void;
    const answered = new Promise<void>(r => (answer = r));
    vi.mocked(selfActivateProvider).mockImplementation(async (_store, _code, ask) => {
      await ask({ mode: 'sandbox', unverifiedConnection: false });
      await answered;
      return { status: 'activated', mode: 'sandbox', unverifiedConnection: false };
    });
    render(
      <>
        <PaymentSettingsPage />
        <ConfirmHost />
      </>
    );
    fireEvent.click(await screen.findByText('kashier'));
    fireEvent.click(await screen.findByRole('button', { name: 'connect.enable.confirmLabel' }));
    expect(screen.getByRole('button', { name: /connect\.enable\.testing/ })).toBeTruthy();
    expect(settingsReads()).toBe(1);
    await act(async () => answer());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(settingsReads()).toBe(2);
    expect(screen.getByText('connect.enable.activated')).toBeTruthy();
  });
});
