// @vitest-environment jsdom
/** The shop list provider: a failed or unreadable read is never "no shops", and the retry fills the list. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));

import { StoreProvider, useStore } from './StoreContext';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Probe() {
  const { stores, loadError, isLoading, reload } = useStore();
  if (isLoading) return <p>loading</p>;
  return (
    <button type="button" onClick={reload}>
      {loadError == null ? `shops ${stores.length}` : `failed ${loadError}`}
    </button>
  );
}

describe.each([
  ['an error answer', { data: null, error: { code: 'X', message: 'boom', status: 500 } }, 'boom'],
  ['an unreadable answer', { data: null, error: null }, ''],
])('shop list: %s', (_name, answer, message) => {
  it('is reported as failed, and the retry loads the list', async () => {
    apiGet.mockResolvedValueOnce(answer);
    apiGet.mockResolvedValue({ data: { stores: [{ id: 's1', name: 'One' }] }, error: null });
    render(
      <StoreProvider>
        <Probe />
      </StoreProvider>
    );
    const failed = await screen.findByRole('button');
    expect(failed.textContent).toBe(`failed ${message}`);
    fireEvent.click(failed);
    expect(await screen.findByText('shops 1')).toBeTruthy();
  });
});
