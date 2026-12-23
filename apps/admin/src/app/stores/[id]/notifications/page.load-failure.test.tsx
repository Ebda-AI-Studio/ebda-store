// @vitest-environment jsdom
/** A failed settings load is an error with "try again", and nothing can be saved over the real settings. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet, apiPut } from '../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
// A STABLE `t` per namespace: the page's fetch effect depends on it.
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: vi.fn() }),
}));
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_owner' } }) }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/EnableOrderAlertsButton', () => ({
  EnableOrderAlertsButton: () => null,
}));
vi.mock('./_components/EventConfigTable', () => ({
  EventConfigTable: ({ onSave }: { onSave: () => void }) => (
    <button type="button" onClick={onSave}>
      save-events
    </button>
  ),
}));
vi.mock('./_components/SmsChannelCard', () => ({ SmsChannelCard: () => null }));
vi.mock('./_components/PushChannelCard', () => ({ PushChannelCard: () => null }));
vi.mock('./_components/BroadcastComposerCard', () => ({ BroadcastComposerCard: () => null }));
vi.mock('./_components/NotificationsLog', () => ({ NotificationsLog: () => null }));
vi.mock('./_components/NotificationsEmptyState', () => ({ NotificationsEmptyState: () => null }));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));

import NotificationsPage from './page';

const ok = (url: string) =>
  Promise.resolve({
    data: url.includes('/logs') ? { logs: [], total: 0 } : { configs: {}, events: [] },
    error: null,
  });
const failing = (part: string) => (url: string) =>
  url.includes(part)
    ? Promise.resolve({ data: null, error: { message: 'boom', status: 500 } })
    : ok(url);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('notification settings: a failed load', () => {
  it.each(['/notifications/configs', '/notifications/events'])(
    'shows the error and offers no save when %s fails, then recovers on retry',
    async part => {
      vi.mocked(apiGet).mockImplementation(failing(part) as never);
      render(<NotificationsPage />);
      expect(await screen.findByText('boom')).toBeTruthy();
      expect(screen.queryByText('save-events')).toBeNull();
      expect(apiPut).not.toHaveBeenCalled();

      vi.mocked(apiGet).mockImplementation(ok as never);
      fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
      expect(await screen.findByText('save-events')).toBeTruthy();
      expect(screen.queryByText('boom')).toBeNull();
    }
  );

  it('a failed log list does not block the settings', async () => {
    vi.mocked(apiGet).mockImplementation(failing('/notifications/logs') as never);
    render(<NotificationsPage />);
    expect(await screen.findByText('save-events')).toBeTruthy();
  });
});
