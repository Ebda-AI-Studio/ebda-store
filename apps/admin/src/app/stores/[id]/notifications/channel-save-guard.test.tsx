// @vitest-environment jsdom
/**
 * A channel save releases the unsaved-changes guard only when the server accepted it: a non-2xx answer or a thrown
 * request keeps the typed credentials protected (sms channel).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ apiGet, apiPut, apiPost: vi.fn() }));
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/EnableOrderAlertsButton', () => ({
  EnableOrderAlertsButton: () => null,
}));
vi.mock('./_components/EventConfigTable', () => ({ EventConfigTable: () => null }));
vi.mock('./_components/PushChannelCard', () => ({ PushChannelCard: () => null }));
vi.mock('./_components/BroadcastComposerCard', () => ({ BroadcastComposerCard: () => null }));
vi.mock('./_components/WebPushToggleCard', () => ({ WebPushToggleCard: () => null }));
vi.mock('./_components/NotificationsLog', () => ({ NotificationsLog: () => null }));
vi.mock('./_components/SmsChannelCard', () => ({
  SmsChannelCard: ({
    onConfigChange,
    onSave,
  }: {
    onConfigChange: (p: Record<string, unknown>) => void;
    onSave: () => void;
  }) => (
    <>
      <button onClick={() => onConfigChange({ senderId: 'EBDA' })}>edit</button>
      <button onClick={onSave}>save</button>
    </>
  ),
}));

import NotificationsPage from './page';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

async function editThenSave() {
  apiGet.mockResolvedValue({ data: null, error: null });
  render(<NotificationsPage />);
  fireEvent.click(await screen.findByText('edit'));
  await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(apiPut).toHaveBeenCalled());
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('notifications sms channel save and the unsaved-changes guard', () => {
  it('releases the guard after the server accepts the save', async () => {
    apiPut.mockResolvedValue({ error: null });
    await editThenSave();
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
  });

  it('keeps the guard armed when the server rejects the save (non-2xx)', async () => {
    apiPut.mockResolvedValue({ error: { message: 'nope' } });
    await editThenSave();
    await new Promise(r => setTimeout(r, 20));
    expect(hasUnsavedChanges()).toBe(true);
  });

  it('keeps the guard armed when the request throws', async () => {
    apiPut.mockRejectedValue(new Error('network'));
    await editThenSave();
    await new Promise(r => setTimeout(r, 20));
    expect(hasUnsavedChanges()).toBe(true);
  });
});
