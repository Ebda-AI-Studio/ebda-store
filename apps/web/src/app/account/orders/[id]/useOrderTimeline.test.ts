// @vitest-environment jsdom
/** The shopper's timeline: a failed load is said so and asked for again on the next open (it used to be marked loaded). */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const getOrderTimeline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { getOrderTimeline } }));

import { useOrderTimeline } from './useOrderTimeline';

const order = { id: 'o1', storeId: 's1' };
const GOOD = {
  success: true,
  data: {
    timeline: [
      { at: '2026-12-01T10:00:00.000Z', source: 'order', kind: 'order.shipped' },
      { at: '2026-12-01T09:00:00.000Z', source: 'audit', kind: 'order.moq_override' }, // no words: left out
    ],
  },
};

beforeEach(() => getOrderTimeline.mockReset());

it.each([
  ['a refused request', () => ({ success: false, error: { code: 'SERVER_ERROR' } })],
  ['a rejected call', () => Promise.reject(new Error('offline'))],
])('%s is a failed load and opening again asks again', async (_n, fail) => {
  getOrderTimeline.mockImplementation(async () => fail());
  const { result } = renderHook(() => useOrderTimeline(order, 'en'));
  await act(async () => result.current.toggle()); // open
  expect(result.current.failed).toBe(true);
  expect(result.current.rows).toEqual([]);
  await act(async () => result.current.toggle()); // close
  getOrderTimeline.mockImplementation(async () => GOOD);
  await act(async () => result.current.toggle()); // open: asks again
  expect(getOrderTimeline).toHaveBeenCalledTimes(2);
  expect(result.current.failed).toBe(false);
  expect(result.current.rows.map(r => r.label)).toEqual(['Shipped']);
});

it('a good load is kept: reopening does not ask again', async () => {
  getOrderTimeline.mockImplementation(async () => GOOD);
  const { result } = renderHook(() => useOrderTimeline(order, 'ar'));
  await act(async () => result.current.toggle());
  await act(async () => result.current.toggle());
  await act(async () => result.current.toggle());
  expect(getOrderTimeline).toHaveBeenCalledTimes(1);
  expect(result.current.rows).toHaveLength(1);
});
