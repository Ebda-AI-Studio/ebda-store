// @vitest-environment jsdom
/** Scan counts that failed to load are an error with "try again", never "no scans". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DEFAULT_QR_DESIGN } from '@ebda/shared/qr';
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
vi.mock('./_components/DesignControls', () => ({ DesignControls: () => null }));
vi.mock('./_components/PreviewPanel', () => ({ PreviewPanel: () => null }));
vi.mock('./_components/TargetPicker', () => ({ TargetPicker: () => null }));
vi.mock('../../../../../lib/api', () => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

import { QrTab } from './QrTab';

const answer = (stats: unknown) =>
  vi.mocked(apiGet).mockImplementation((async (url: string) => {
    if (url.includes('/qr/stats')) return stats;
    if (url.includes('/qr/settings'))
      return {
        data: {
          settings: { design: DEFAULT_QR_DESIGN },
          slug: 'shop',
          domain: null,
          hasWhatsapp: false,
        },
        error: null,
      };
    return { data: { store: { name: 'Shop' } }, error: null };
  }) as never);

afterEach(cleanup);

describe('QR scan counts: a failed request', () => {
  it('shows the error with a retry, not the empty text', async () => {
    answer({ data: null, error: { message: 'boom' } });
    render(<QrTab storeId="s1" />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.qr.stats.empty)).toBeNull();

    answer({ data: { rows: [] }, error: null });
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.qr.stats.empty)).toBeTruthy();
  });
});
