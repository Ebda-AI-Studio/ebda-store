// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { apiGetQuiet } = vi.hoisted(() => ({ apiGetQuiet: vi.fn() }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@/lib/api', () => ({ apiGetQuiet, apiPost: vi.fn() }));

import { SuspensionNotice } from './SuspensionNotice';
import { invalidateSuspension } from '@/lib/suspension-read';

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

  it('a failed read is not cached as "not suspended": the next mount asks again', async () => {
    apiGetQuiet.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    const first = render(<SuspensionNotice storeId="flaky" />);
    await waitFor(() => expect(apiGetQuiet).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    first.unmount();
    apiGetQuiet.mockResolvedValue({
      data: { suspended: true, kind: 'policy', reason: 'x', suspendedAt: null, appeal: null },
      error: null,
    });
    render(<SuspensionNotice storeId="flaky" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(apiGetQuiet).toHaveBeenCalledTimes(2);
  });

  it('invalidateSuspension drops the shared read so a status flip shows at once', async () => {
    apiGetQuiet.mockResolvedValue({ data: { suspended: false }, error: null });
    const first = render(<SuspensionNotice storeId="flip" />);
    await waitFor(() => expect(apiGetQuiet).toHaveBeenCalledTimes(1));
    first.unmount();
    invalidateSuspension('flip');
    apiGetQuiet.mockResolvedValue({
      data: { suspended: true, kind: 'policy', reason: 'x', suspendedAt: null, appeal: null },
      error: null,
    });
    render(<SuspensionNotice storeId="flip" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
