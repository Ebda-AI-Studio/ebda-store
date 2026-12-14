// @vitest-environment jsdom
/** QA-81: the one super-admin suspend / reinstate / activate control: required reason, in-page confirm, errors shown. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => (k: string, v?: Record<string, string>) => {
    const s = lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`;
    return v ? s.replace(/\{(\w+)\}/g, (_m, n) => v[n]) : s;
  },
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
const toastSuccess = vi.fn();
vi.mock('@ebda/ui', () => ({
  Modal: ({
    isOpen,
    children,
    title,
  }: {
    isOpen: boolean;
    children: React.ReactNode;
    title?: string;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
  useToast: () => ({ success: toastSuccess }),
  cn: (...a: string[]) => a.filter(Boolean).join(' '),
}));
const apiPatch = vi.fn();
vi.mock('@/lib/api', () => ({ apiPatch: (...a: unknown[]) => apiPatch(...a) }));
const invalidateSuspension = vi.fn();
vi.mock('@/lib/suspension-read', () => ({
  invalidateSuspension: (...a: unknown[]) => invalidateSuspension(...a),
}));

import { StoreStatusControl } from './StoreStatusControl';

const confirm = vi.spyOn(window, 'confirm');
const mount = (status: string, onChanged = vi.fn()) => {
  render(
    <StoreStatusControl storeId="s1" storeName="متجر ليلى" status={status} onChanged={onChanged} />
  );
  return onChanged;
};
const T = (k: string) => lookup(ar, `storeStatus.${k}`);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StoreStatusControl', () => {
  it('offers Suspend for an active AND an inactive store (QA-81: inactive had no suspend)', () => {
    for (const status of ['active', 'inactive']) {
      mount(status);
      expect(screen.getByRole('button', { name: T('suspendTitle') })).toBeTruthy();
      expect(screen.queryByRole('button', { name: T('reinstateTitle') })).toBeNull();
      // a closed store can also be opened again; an active one cannot
      expect(!!screen.queryByRole('button', { name: T('activateTitle') })).toBe(
        status === 'inactive'
      );
      cleanup();
    }
  });

  it('refuses to suspend without a reason: no request, the field says why', async () => {
    mount('active');
    fireEvent.click(screen.getByRole('button', { name: T('suspendTitle') }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('suspendConfirm') })
    );
    expect(apiPatch).not.toHaveBeenCalled();
    const field = screen.getByLabelText(T('reasonLabel'));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(T('reasonRequired'))).toBeTruthy();
  });

  it('whitespace is not a reason: a fresh dialog with only spaces sends nothing', async () => {
    mount('active');
    fireEvent.click(screen.getByRole('button', { name: T('suspendTitle') }));
    // no empty submit first, so the confirm button is live and the click reaches the trim check
    fireEvent.change(screen.getByLabelText(T('reasonLabel')), { target: { value: '   ' } });
    const confirmButton = within(screen.getByRole('dialog')).getByRole('button', {
      name: T('suspendConfirm'),
    });
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirmButton);
    expect(apiPatch).not.toHaveBeenCalled();
    expect(screen.getByText(T('reasonRequired'))).toBeTruthy();
  });

  it('a request that throws leaves the dialog usable and says it failed', async () => {
    apiPatch.mockRejectedValue(new Error('network down'));
    mount('active');
    fireEvent.click(screen.getByRole('button', { name: T('suspendTitle') }));
    fireEvent.change(screen.getByLabelText(T('reasonLabel')), { target: { value: 'spam' } });
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: T('suspendConfirm') }));
    await waitFor(() => expect(screen.getByText(T('failed'))).toBeTruthy());
    expect(
      (within(dialog).getByRole('button', { name: T('suspendConfirm') }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
  });

  it('suspends with the trimmed reason, confirms in the page (no window.confirm) and reloads', async () => {
    apiPatch.mockResolvedValue({ data: {}, error: null });
    const onChanged = mount('active');
    fireEvent.click(screen.getByRole('button', { name: T('suspendTitle') }));
    fireEvent.change(screen.getByLabelText(T('reasonLabel')), {
      target: { value: '  مخالفة سياسة الاستخدام  ' },
    });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('suspendConfirm') })
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(apiPatch).toHaveBeenCalledWith('/api/v1/stores/s1/status', {
      status: 'suspended',
      reason: 'مخالفة سياسة الاستخدام',
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith(T('suspendedToast'), expect.any(String));
    expect(invalidateSuspension).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the failure inside the dialog and does not reload when the API refuses', async () => {
    apiPatch.mockResolvedValue({ data: null, error: { message: 'MFA required', status: 403 } });
    const onChanged = mount('active');
    fireEvent.click(screen.getByRole('button', { name: T('suspendTitle') }));
    fireEvent.change(screen.getByLabelText(T('reasonLabel')), { target: { value: 'سبب' } });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('suspendConfirm') })
    );
    expect((await screen.findByRole('alert')).textContent).toBe('MFA required');
    expect(onChanged).not.toHaveBeenCalled();
    expect(invalidateSuspension).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a suspended store offers Reinstate (confirm in page, no reason sent) and links to the appeals', async () => {
    apiPatch.mockResolvedValue({ data: {}, error: null });
    const onChanged = mount('suspended');
    expect(screen.queryByRole('button', { name: T('suspendTitle') })).toBeNull();
    expect(screen.getByRole('link', { name: T('appealsLink') }).getAttribute('href')).toBe(
      '/trust-requests'
    );
    fireEvent.click(screen.getByRole('button', { name: T('reinstateTitle') }));
    expect(apiPatch).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('reinstateConfirm') })
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(apiPatch).toHaveBeenCalledWith('/api/v1/stores/s1/status', { status: 'active' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('reinstating a store that was closed before the suspension says it is still closed', async () => {
    apiPatch.mockResolvedValue({ data: { status: 'inactive' }, error: null });
    const onChanged = mount('suspended');
    fireEvent.click(screen.getByRole('button', { name: T('reinstateTitle') }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('reinstateConfirm') })
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toastSuccess).toHaveBeenCalledWith(T('liftedClosedToast'), expect.any(String));
  });

  it('activating a closed store with no delivery price shows why, with a link to set it', async () => {
    apiPatch.mockResolvedValue({
      data: null,
      error: {
        code: 'DELIVERY_PRICE_REQUIRED',
        message: 'Set a delivery price first',
        status: 400,
      },
    });
    const onChanged = mount('inactive');
    fireEvent.click(screen.getByRole('button', { name: T('activateTitle') }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: T('activateConfirm') })
    );
    const alert = await screen.findByRole('alert');
    expect(apiPatch).toHaveBeenCalledWith('/api/v1/stores/s1/status', { status: 'active' });
    expect(alert.textContent).toContain('Set a delivery price first');
    expect(
      within(alert)
        .getByRole('link', { name: T('openDelivery') })
        .getAttribute('href')
    ).toBe('/stores/s1/shipping');
    expect(onChanged).not.toHaveBeenCalled();
  });
});
