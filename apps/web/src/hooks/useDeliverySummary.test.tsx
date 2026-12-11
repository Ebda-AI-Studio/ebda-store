// @vitest-environment jsdom
/** What the cart asks the server about delivery, and that the server's live VAT reaches it. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get } }));

import { useDeliverySummary } from './useDeliverySummary';

afterEach(cleanup);

it('sends the discount with the goods total, asks again when it changes, and hands over the VAT of the answer', async () => {
  const vat = { ratePercent: 14, includedInPrice: false };
  get.mockResolvedValue({ success: true, data: { state: 'one', vat } });
  const view = renderHook(
    ({ discount }) => useDeliverySummary('s1', { orderTotal: 30_000, discount }),
    { initialProps: { discount: 3000 } }
  );
  const query = (n: number) =>
    new URL(String(get.mock.calls[n]?.[0]), 'https://shop.test').searchParams;
  await waitFor(() => expect(view.result.current.summary?.vat).toEqual(vat));
  expect(query(0).get('orderTotal')).toBe('30000');
  expect(query(0).get('discount')).toBe('3000');

  view.rerender({ discount: 4500 });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(query(1).get('discount')).toBe('4500');
});
