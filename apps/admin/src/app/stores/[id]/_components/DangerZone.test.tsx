// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  useToast: () => ({ success: vi.fn() }),
  cn: (...a: string[]) => a.filter(Boolean).join(' '),
}));
const apiPatch = vi.fn();
vi.mock('@/lib/api', () => ({ apiPatch: (...a: unknown[]) => apiPatch(...a) }));
vi.mock('@/lib/suspension-read', () => ({ invalidateSuspension: vi.fn() }));

import { DangerZone } from './DangerZone';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The danger zone's status row is the shared StoreStatusControl; a refused activation shows inside its dialog.
const activateClosedStore = async (error: { code?: string; message: string }) => {
  apiPatch.mockResolvedValue({ data: null, error });
  const onStatusChanged = vi.fn();
  render(
    <DangerZone
      onRequestDelete={() => {}}
      storeId="s1"
      storeName="Laila"
      status="inactive"
      onStatusChanged={onStatusChanged}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'activateTitle' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'activateConfirm' })
  );
  const alert = await screen.findByRole('alert');
  expect(onStatusChanged).not.toHaveBeenCalled();
  return alert;
};

describe('DangerZone: a refused activation', () => {
  it('a missing delivery price shows the reason and leads to the prices', async () => {
    const alert = await activateClosedStore({
      code: 'DELIVERY_PRICE_REQUIRED',
      message: 'Set a delivery price',
    });
    expect(alert.textContent).toContain('Set a delivery price');
    expect(within(alert).getByRole('link', { name: 'openDelivery' }).getAttribute('href')).toBe(
      '/stores/s1/shipping'
    );
  });

  it('any other refusal shows its reason only', async () => {
    const alert = await activateClosedStore({ code: 'FORBIDDEN', message: 'Not allowed' });
    expect(alert.textContent).toContain('Not allowed');
    expect(within(alert).queryByRole('link', { name: 'openDelivery' })).toBeNull();
  });
});
