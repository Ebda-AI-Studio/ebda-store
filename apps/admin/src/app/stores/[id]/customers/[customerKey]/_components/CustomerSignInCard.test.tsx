// @vitest-environment jsdom
/**
 * Row 3807: the owner blocks or unblocks a customer's sign-in. It asks first, says what the block does and does not do, and
 * changes nothing on screen unless the server said yes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPut } = vi.hoisted(() => ({ apiPut: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiPut }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});

import { CustomerSignInCard } from './CustomerSignInCard';

const card = (status: 'active' | 'suspended', onChanged = vi.fn()) => {
  render(<CustomerSignInCard storeId="s1" customerId="c1" status={status} onChanged={onChanged} />);
  return onChanged;
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  cleanup();
  apiPut.mockReset();
});

describe('CustomerSignInCard', () => {
  it('asks before blocking, then suspends and reports the new status', async () => {
    apiPut.mockResolvedValue({ data: {} });
    const onChanged = card('active');
    press('block');
    expect(apiPut).not.toHaveBeenCalled();
    expect(screen.getByText('confirmStill')).toBeTruthy();
    press('confirmBlock');
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('suspended'));
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/customers/c1/status', {
      status: 'suspended',
    });
  });

  it('a blocked account is offered back, without a question', async () => {
    apiPut.mockResolvedValue({ data: {} });
    const onChanged = card('suspended');
    press('unblock');
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('active'));
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/customers/c1/status', {
      status: 'active',
    });
  });

  it('a refusal shows our own translated line and keeps the old status', async () => {
    apiPut.mockResolvedValue({ error: { message: 'Not allowed while impersonating' } });
    const onChanged = card('suspended');
    press('unblock');
    expect((await screen.findByRole('alert')).textContent).toBe('failed');
    expect(onChanged).not.toHaveBeenCalled();
  });
});
