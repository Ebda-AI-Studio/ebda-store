// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { apiGetQuiet } = vi.hoisted(() => ({ apiGetQuiet: vi.fn() }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@/lib/api', () => ({ apiGetQuiet, apiPost: vi.fn() }));

import { SuspensionNotice } from './SuspensionNotice';

afterEach(() => {
  cleanup();
  apiGetQuiet.mockReset();
});

describe('SuspensionNotice', () => {
  it('renders nothing for a healthy store ({ suspended: false })', async () => {
    apiGetQuiet.mockResolvedValue({ data: { suspended: false }, error: null });
    const { container } = render(<SuspensionNotice storeId="healthy" />);
    await waitFor(() => expect(apiGetQuiet).toHaveBeenCalled());
    expect(container.querySelector('#suspension-notice')).toBeNull();
  });

  it('shows the banner for a suspended store', async () => {
    apiGetQuiet.mockResolvedValue({
      data: { suspended: true, kind: 'billing', reason: 'unpaid', suspendedAt: null, appeal: null },
      error: null,
    });
    render(<SuspensionNotice storeId="susp" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('suspended.billingHint')).toBeTruthy();
  });

  it('two mounts of the same store (loading skeleton + page) read the API once', async () => {
    apiGetQuiet.mockResolvedValue({ data: { suspended: false }, error: null });
    render(
      <>
        <SuspensionNotice storeId="dup" />
        <SuspensionNotice storeId="dup" />
      </>
    );
    await waitFor(() => expect(apiGetQuiet).toHaveBeenCalledTimes(1));
  });
});
