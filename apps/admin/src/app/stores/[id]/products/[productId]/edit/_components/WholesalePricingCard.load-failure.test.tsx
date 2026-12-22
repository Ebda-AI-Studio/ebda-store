// @vitest-environment jsdom
/** Price breaks that failed to load are an error with "try again", never "none yet". */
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
vi.mock('../../../../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => false, isLoading: false }),
}));
vi.mock('../../../../../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

import { WholesalePricingCard } from './WholesalePricingCard';

afterEach(cleanup);

describe('wholesale price breaks: a failed request', () => {
  it('shows the error with a retry, not the empty text', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    // The card sits inside the product form: "try again" must not submit it.
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <WholesalePricingCard
          storeId="s1"
          productId="p1"
          priceMinor={1000}
          costPriceMinor={null}
          moq={null}
          audience="public"
          vatBasis={null}
        />
      </form>
    );
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.wholesale.pricing.empty)).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({ data: { tiers: [] }, error: null } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.wholesale.pricing.empty)).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
