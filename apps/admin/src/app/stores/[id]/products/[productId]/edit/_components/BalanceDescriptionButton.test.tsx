// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('../../../../../../../lib/api', () => api);
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { BalanceDescriptionButton } from './BalanceDescriptionButton';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const result = { name: 'a', nameAr: 'ب', description: 'c', descriptionAr: 'د' };

describe('BalanceDescriptionButton compact (B7.2: one assist per group)', () => {
  it('is ONE button; after a balance the same button becomes Revert, and back', async () => {
    api.apiPost.mockResolvedValue({ data: result });
    const onBalanced = vi.fn();
    render(<BalanceDescriptionButton compact storeId="s" productId="p" onBalanced={onBalanced} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button').textContent).toContain('balanceLanguages');
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('button').textContent).toContain('revert'));
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(api.apiPost.mock.calls[0][0]).toContain('balance-description');
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() =>
      expect(screen.getByRole('button').textContent).toContain('balanceLanguages')
    );
    expect(api.apiPost.mock.calls[1][0]).toContain('revert-balance');
    expect(onBalanced).toHaveBeenCalledTimes(2);
  });

  it('is a 32px ghost button whose 44px hit area also applies on touch screens', () => {
    render(<BalanceDescriptionButton compact storeId="s" productId="p" />);
    const cls = screen.getByRole('button').className;
    expect(cls).toContain('h-8');
    expect(cls).toContain('before:-inset-y-1.5');
    expect(cls).toContain('[@media(pointer:fine)]:before:hidden');
  });
});
