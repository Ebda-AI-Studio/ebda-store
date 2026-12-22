// @vitest-environment jsdom
/** Footer links that failed to load are an error with "try again": the defaults are neither shown nor saved. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet, apiPut } from '../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../lib/api', () => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

import { FooterLinksEditor } from './FooterLinksEditor';

afterEach(cleanup);

describe('footer links: a failed request', () => {
  it('shows the error with a retry and saves nothing', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    const saveRef: React.MutableRefObject<(() => Promise<boolean>) | null> = { current: null };
    render(<FooterLinksEditor storeId="s1" saveRef={saveRef} />);
    expect(await screen.findByText('boom')).toBeTruthy();
    // not saved, and must not read as saved
    expect(await saveRef.current!()).toBe(false);
    expect(apiPut).not.toHaveBeenCalled();

    vi.mocked(apiGet).mockResolvedValue({
      data: { store: { settings: {} } },
      error: null,
    } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    await vi.waitFor(() => expect(screen.queryByText('boom')).toBeNull());
  });
});
