// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut, confirmMock, toast } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  confirmMock: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => confirmMock }));
vi.mock('../lib/api', () => ({ apiGet, apiPut }));
vi.mock('@ebda/ui', () => ({ useToast: () => toast }));
vi.mock('../i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});

import { OwnerMailsPanel } from './OwnerMailsPanel';

const ENDPOINT = '/api/v1/admin/owner-mails';
const state = () => screen.getByRole('switch').getAttribute('aria-checked');

beforeEach(() => {
  vi.resetAllMocks();
  apiGet.mockResolvedValue({ data: { enabled: true }, error: null });
});
afterEach(cleanup);

describe('the switch of the owner mails', () => {
  it('asks first, then saves', async () => {
    confirmMock.mockResolvedValue(true);
    apiPut.mockResolvedValue({ data: { enabled: false }, error: null });
    render(<OwnerMailsPanel />);
    fireEvent.click(await screen.findByRole('switch'));
    await waitFor(() => expect(state()).toBe('false'));
    expect(confirmMock.mock.calls[0]![0].consequence).toBe('ownerMails.confirmOff');
    expect(apiPut).toHaveBeenCalledWith(ENDPOINT, { enabled: false });
  });

  it('a declined question saves nothing; a failed save leaves the switch where it was', async () => {
    confirmMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    apiPut.mockResolvedValue({ data: null, error: { message: 'down' } });
    render(<OwnerMailsPanel />);
    fireEvent.click(await screen.findByRole('switch'));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(apiPut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(state()).toBe('true');
  });

  it('an unreadable setting shows an error, never a switch', async () => {
    apiGet.mockResolvedValue({ data: null, error: { message: 'down' } });
    render(<OwnerMailsPanel />);
    expect((await screen.findByRole('alert')).textContent).toBe('ownerMails.loadFailed');
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
