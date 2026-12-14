// @vitest-environment jsdom
/** "Waiting for payment" is the server's figure; an answer without it is unknown, never zero. */
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../../../lib/api', () => api);

import { useStorePulse } from './useStorePulse';

afterEach(cleanup);
const answer = (data: unknown) =>
  api.apiGet.mockImplementation(async (url: string) =>
    url.includes('/payment-status') ? { data, error: null } : { data: null, error: { code: 'X' } }
  );

it('shows the unpaid cash order', async () => {
  answer({ payments: [], waiting: { orders: 1, amount: 326000 } });
  const { result } = renderHook(() => useStorePulse('s1', 'last_7'));
  await waitFor(() => expect(result.current.pulse.unpaid).toEqual({ orders: 1, revenue: 326000 }));
});

it('an answer without the figure is an error, not "nothing to collect"', async () => {
  answer({ payments: [] });
  const { result } = renderHook(() => useStorePulse('s1', 'last_7'));
  await waitFor(() => expect(result.current.pulse.unpaid).toBe('error'));
});
