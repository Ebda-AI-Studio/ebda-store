// @vitest-environment jsdom
/** Add-on history that failed to load is an error with "try again", never "no purchases". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiRequest: vi.fn(),
}));

import AddonsPage from './page';

const addons = {
  cardAvailable: false,
  instapayAvailable: false,
  termDays: 30,
  addons: [],
  ai: { baseCap: 0, extra: 0, cap: 0, used: 0, remaining: 0, byFeature: [], packs: [] },
};
const answer = (history: unknown) =>
  vi
    .mocked(apiGet)
    .mockImplementation((async (url: string) =>
      url.endsWith('/history') ? history : { data: addons, error: null }) as never);

afterEach(cleanup);

describe('add-on history: a failed request', () => {
  it('shows the error with a retry, not the empty text', async () => {
    answer({ data: null, error: { message: 'boom' } });
    render(<AddonsPage />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.addons.historyEmpty)).toBeNull();

    answer({ data: { items: [] }, error: null });
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.addons.historyEmpty)).toBeTruthy();
  });
});
