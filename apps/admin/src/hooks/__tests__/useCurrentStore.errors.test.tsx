// @vitest-environment jsdom
/**
 * A store read that fails says WHY: a 403 (staff on the owner-only GET /stores/:id) is a permission refusal, a 404 is
 * a missing store, anything else is a retryable failure. Before this every failure became "Store not found".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => api);

import { isForbiddenError, StoreFetchError, useCurrentStore } from '../useCurrentStore';

function Probe({ id }: { id: string }) {
  const { error, isLoading, store } = useCurrentStore(id);
  if (isLoading) return <p data-testid="s">loading</p>;
  if (store) return <p data-testid="s">ok</p>;
  return (
    <p data-testid="s">
      {isForbiddenError(error)
        ? 'forbidden'
        : error?.message === 'Store not found'
          ? 'missing'
          : 'failed'}
    </p>
  );
}
const run = async (id: string, res: unknown) => {
  api.apiGet.mockResolvedValueOnce(res);
  render(<Probe id={id} />);
  await waitFor(() => expect(screen.getByTestId('s').textContent).not.toBe('loading'));
  return screen.getByTestId('s').textContent;
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useCurrentStore failure kinds', () => {
  it('403 FORBIDDEN is forbidden, not "Store not found"', async () => {
    expect(
      await run('s-403', { data: null, error: { status: 403, code: 'FORBIDDEN', message: 'no' } })
    ).toBe('forbidden');
  });
  it('404 is a missing store', async () => {
    expect(
      await run('s-404', {
        data: null,
        error: { status: 404, code: 'STORE_NOT_FOUND', message: 'x' },
      })
    ).toBe('missing');
  });
  it('a 500 is a failure, neither forbidden nor missing', async () => {
    expect(
      await run('s-500', {
        data: null,
        error: { status: 500, code: 'SERVER_ERROR', message: 'boom' },
      })
    ).toBe('failed');
  });
  it('a store is returned on success', async () => {
    expect(await run('s-ok', { data: { store: { id: 's-ok', name: 'A' } }, error: null })).toBe(
      'ok'
    );
  });
  it('isForbiddenError only matches a 403 StoreFetchError', () => {
    expect(isForbiddenError(new StoreFetchError('x', 403))).toBe(true);
    expect(isForbiddenError(new StoreFetchError('x', 404))).toBe(false);
    expect(isForbiddenError(new Error('x'))).toBe(false);
    expect(isForbiddenError(null)).toBe(false);
  });
});
