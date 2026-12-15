// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('@/lib/api', () => ({ apiPost: h.apiPost }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<object>()),
  useToast: () => ({ info: h.info, error: h.error, success: h.success }),
}));

import { CheckNowButton } from './CheckNowButton';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const press = async (code: string, message = 'server english text') => {
  h.apiPost.mockResolvedValue({ error: { code, message } });
  render(<CheckNowButton storeId="s1" kind="scan" />);
  fireEvent.click(screen.getByTestId('check-now-scan'));
  await waitFor(() => expect(h.apiPost).toHaveBeenCalled());
};

describe('Check now: refusals are answers, not "could not start"', () => {
  it.each([
    ['AI_DISABLED_BY_MERCHANT', 'aiOff'],
    ['AI_STORE_BILLING_SUSPENDED', 'aiBillingPaused'],
    ['STORE_AI_SUSPENDED', 'aiStoreSuspended'],
  ])('%s shows the translated sentence %s as info', async (code, key) => {
    await press(code);
    await waitFor(() => expect(h.info).toHaveBeenCalledWith(key));
    expect(h.error).not.toHaveBeenCalled();
  });

  it('an unknown failure is still an error', async () => {
    await press('BOOM');
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('checkFailed', 'server english text'));
  });
});
