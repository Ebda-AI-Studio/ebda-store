// @vitest-environment jsdom
/** Product search for a QR target: a newer term cancels the older request and its late answer is dropped. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('../../../../../../lib/api', () => api);

import { TargetPicker } from './TargetPicker';

const product = (slug: string) => ({ id: slug, name: slug, slug });
const answer = (slug: string) => ({ data: { products: [product(slug)] }, error: null });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('TargetPicker product search', () => {
  it('cancels the older request and never lists its late answer', async () => {
    let answerOld: (v: unknown) => void = () => {};
    api.apiGet
      .mockImplementationOnce(() => new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValue(answer('new-shirt'));
    render(
      <TargetPicker
        storeId="store-1"
        target={{ kind: 'product' }}
        onChange={() => {}}
        hasWhatsapp={false}
        link={null}
      />
    );
    const box = screen.getByLabelText('productSearch');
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
