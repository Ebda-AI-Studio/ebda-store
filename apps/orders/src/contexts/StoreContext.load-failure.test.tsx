// @vitest-environment jsdom
/** Row 4067: a shop list that could not be read is not an account with no shops, and it can be read again. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet: h.apiGet }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

import { StoreProvider, useStore } from './StoreContext';

function Probe() {
  const { isLoading, loadFailed, stores, reload } = useStore();
  if (isLoading) return <p>loading</p>;
  return (
    <button type="button" onClick={reload}>
      {loadFailed ? 'failed' : `shops ${stores.length}`}
    </button>
  );
}

afterEach(() => cleanup());

describe('StoreProvider (orders app)', () => {
  it.each([
    ['refused', () => Promise.resolve({ data: null, error: { message: 'no' } })],
    ['dropped', () => Promise.reject(new Error('offline'))],
  ])('a %s read says so, and retry reads again', async (_name, fail) => {
    h.apiGet
      .mockReset()
      .mockImplementationOnce(fail)
      .mockResolvedValue({ data: { stores: [{ id: 's1', name: 'One' }] }, error: null });
    render(
      <StoreProvider>
        <Probe />
      </StoreProvider>
    );
    fireEvent.click(await screen.findByText('failed'));
    expect(await screen.findByText('shops 1')).toBeTruthy();
  });
});
