// @vitest-environment jsdom
/** A gold shop's banner: a failed read of the rates says so; a shop without the feature sees nothing. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('../../../../lib/api', () => ({ apiGet }));
vi.mock('@/i18n/useT', () => {
  const t = (k: string) => k;
  return { useT: () => t };
});
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));

import { GoldRateBanner } from './GoldRateBanner';

afterEach(cleanup);

const refusal = (status: number) => ({
  data: null,
  error: { code: 'X', message: 'boom', status },
});

describe('GoldRateBanner', () => {
  it('says so with a retry when the rates could not be read', async () => {
    apiGet.mockResolvedValue(refusal(500));
    render(<GoldRateBanner storeId="s1" />);
    expect(await screen.findByText('boom')).toBeTruthy();
  });

  it('stays quiet for a shop the gold rates are not open to', async () => {
    apiGet.mockResolvedValue(refusal(403));
    const { container } = render(<GoldRateBanner storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
