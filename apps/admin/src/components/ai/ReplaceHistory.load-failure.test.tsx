// @vitest-environment jsdom
/** Undo history that failed to load is an error with "try again", never "no runs". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../lib/api';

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
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

import { ReplaceHistory } from './ReplaceHistory';

afterEach(cleanup);

describe('AI replace history: a failed request', () => {
  it('shows the error with a retry, not the empty text', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(<ReplaceHistory storeId="s1" mode="runs" />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.aiTools.undo.empty)).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({ data: [], error: null } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.aiTools.undo.empty)).toBeTruthy();
  });
});
