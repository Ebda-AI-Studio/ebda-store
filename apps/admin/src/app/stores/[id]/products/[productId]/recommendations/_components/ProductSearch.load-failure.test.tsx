// @vitest-environment jsdom
/** A failed product search is an error with "try again", never "no results". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../../../../../lib/api';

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
vi.mock('../../../../../../../lib/api', () => ({ apiGet: vi.fn() }));

import { ProductSearch } from './ProductSearch';

const excludeIds: string[] = [];
afterEach(cleanup);

describe('recommendation product search: a failed request', () => {
  it('shows the error with a retry, not "no results"', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(<ProductSearch storeId="s1" onSelect={vi.fn()} excludeIds={excludeIds} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'shirt' } });
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.products.recommendations.search.noResults)).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({ data: { products: [] }, error: null } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.products.recommendations.search.noResults)).toBeTruthy();
  });
});
