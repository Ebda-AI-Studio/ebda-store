// @vitest-environment jsdom
/**
 * The recovery-settings save must only release the unsaved-changes guard when the server accepted it: a non-2xx
 * answer or a thrown request leaves the guard ARMED so the typed values are not silently dropped on navigation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ apiGet, apiPut }));
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/StatsGrid', () => ({ StatsGrid: () => null }));
vi.mock('./_components/CartEmailNudge', () => ({ CartEmailNudge: () => null }));
vi.mock('./_components/AbandonedCartsTable', () => ({ AbandonedCartsTable: () => null }));
vi.mock('./_components/RecoveryCampaignForm', () => ({
  RecoveryCampaignForm: ({
    onPatch,
    onSave,
  }: {
    onPatch: (p: Record<string, unknown>) => void;
    onSave: () => void;
  }) => (
    <>
      <button onClick={() => onPatch({ marker: 'edited' })}>edit</button>
      <button onClick={onSave}>save</button>
    </>
  ),
}));

import AbandonedCartsPage from './page';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

async function editThenSave() {
  apiGet.mockImplementation(async (url: string) =>
    url.endsWith('/config') ? { data: { config: {} }, error: null } : { data: null, error: null }
  );
  render(<AbandonedCartsPage />);
  fireEvent.click(await screen.findByText('edit'));
  await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(apiPut).toHaveBeenCalled());
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('abandoned-carts config save and the unsaved-changes guard', () => {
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
