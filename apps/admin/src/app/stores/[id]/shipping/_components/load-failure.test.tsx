// @vitest-environment jsdom
/** A shipping card whose load failed shows the error, not empty fields that could be saved over the real ones. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet, apiPut } from '../../../../../lib/api';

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
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('@ebda/ui', () => ({ useToast: () => toast, SignedNumber: () => null }));
vi.mock('../../../../../components/RowActions', () => ({ RowActions: () => null }));
vi.mock('../../../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiFetch: vi.fn(),
}));

import { AreaRateEditor } from './AreaRateEditor';
import { ReturnPolicyCard } from './ReturnPolicyCard';

const failed = () =>
  Promise.resolve({ data: null, error: { code: 'SERVER_ERROR', message: 'boom', status: 500 } });
const ok = () => Promise.resolve({ data: { rates: [], store: {} }, error: null });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('shipping cards: a failed load', () => {
  it.each([
    ['area rates', () => <AreaRateEditor storeId="s1" />],
    ['return policy', () => <ReturnPolicyCard storeId="s1" />],
  ])('%s: error and retry, no fields, then the fields', async (_name, card) => {
    vi.mocked(apiGet).mockImplementation(failed as never);
    const { container } = render(card());
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(container.querySelector('input, select')).toBeNull();
    expect(apiPut).not.toHaveBeenCalled();

    vi.mocked(apiGet).mockImplementation(ok as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    await waitFor(() => expect(container.querySelector('input, select')).not.toBeNull());
    expect(screen.queryByText('boom')).toBeNull();
  });
});
