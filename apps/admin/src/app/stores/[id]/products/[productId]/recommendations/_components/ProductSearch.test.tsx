// @vitest-environment jsdom
/** Recommendation product search: a newer term cancels the older request and its late answer is dropped. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('../../../../../../../lib/api', () => api);

import { ProductSearch } from './ProductSearch';

const product = (name: string) => ({ id: name, name, price: 100, images: [], status: 'active' });
const answer = (name: string) => ({ data: { products: [product(name)] }, error: null });
const NONE: string[] = [];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('ProductSearch', () => {
  it('cancels the older request and never lists its late answer', async () => {
    let answerOld: (v: unknown) => void = () => {};
    api.apiGet
      .mockImplementationOnce(() => new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValue(answer('new-shirt'));
    render(<ProductSearch storeId="store-1" onSelect={() => {}} excludeIds={NONE} />);
    const box = screen.getByPlaceholderText('placeholder');
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: 'sh' } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(api.apiGet).toHaveBeenCalledTimes(1);
    fireEvent.change(box, { target: { value: 'shirt' } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('new-shirt')).toBeTruthy();
    expect((api.apiGet.mock.calls[0]?.[2] as AbortSignal).aborted).toBe(true);

    await act(async () => {
      answerOld(answer('old-shoe'));
    });
    expect(screen.queryByText('old-shoe')).toBeNull();
    expect(screen.getByText('new-shirt')).toBeTruthy();
  });
});
