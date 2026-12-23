// @vitest-environment jsdom
/**
 * Saving the shop's details: every refusal is said (not only the ones whose text holds "slug"), the address limit is the server's,
 * and an address that was taken and saved with a number is announced.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const state = vi.hoisted(() => ({
  answer: null as unknown,
  puts: 0,
  store: { id: 's1', name: 'Shop', slug: 'shop', plan: 'starter', status: 'active' },
}));

vi.mock('../../apps/admin/src/lib/api', () => ({
  apiPut: async () => {
    state.puts++;
    return state.answer;
  },
}));
vi.mock('../../apps/admin/src/hooks/useCurrentStore', () => ({
  StoreFetchError: class extends Error {},
  useCurrentStore: () => ({ store: state.store, isLoading: false, error: null, refetch: () => {} }),
}));

import { useDashboardData } from '../../apps/admin/src/app/stores/[id]/_hooks/useDashboardData';

const t = (key: string) => key;

async function save(slug: string) {
  const hook = renderHook(() => useDashboardData('s1'));
  act(() => hook.result.current.setEditForm(f => ({ ...f, slug })));
  await act(async () => {
    await hook.result.current.handleSave(t);
  });
  return hook;
}

afterEach(() => {
  cleanup();
  state.puts = 0;
});

describe('store address save', () => {
  it('a refused address shows the server message', async () => {
    state.answer = {
      data: null,
      error: { code: 'SLUG_RESERVED', message: 'Store address is reserved' },
    };
    const hook = await save('admin-x');
    expect(hook.result.current.formErrors.slug).toBe('Store address is reserved');
  });

  it('any other refusal is said too', async () => {
    state.answer = { data: null, error: { code: 'FORBIDDEN', message: 'Not allowed' } };
    const hook = await save('newshop');
    expect(hook.result.current.formErrors.form).toBe('Not allowed');
  });

  it('a 41 character address is stopped before it is sent', async () => {
    const hook = await save('a'.repeat(41));
    expect(state.puts).toBe(0);
    expect(hook.result.current.formErrors.slug).toBe('slugTooLong');
  });

  it('an address saved with a number is announced', async () => {
    state.answer = { data: { store: { ...state.store, slug: 'taken-1' } }, error: null };
    const hook = await save('taken');
    expect(hook.result.current.formErrors.savedSlug).toBe('taken-1');
  });
});
