// @vitest-environment jsdom
/**
 * The delivery fee override on a phone order: the server takes it from a store admin only and refuses the WHOLE order from
 * anyone else (403 SHIPPING_OVERRIDE_FORBIDDEN), so staff are not offered the field.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({ role: 'staff' }));

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true, rich: (k: string) => k }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => {
  const params = { id: 's1' };
  const router = { push: () => {}, refresh: () => {} };
  return { useParams: () => params, useRouter: () => router };
});
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: async () => ({ data: null, error: null }),
  apiPost: async () => ({ data: null, error: null }),
}));
vi.mock('../../apps/admin/src/lib/auth', () => ({
  useAuth: () => ({ user: { role: state.role } }),
}));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/components/SearchPicker', () => ({ SearchPicker: () => null }));

import { ToastProvider } from '@ebda/ui';
import NewOrderPage from '../../apps/admin/src/app/stores/[id]/orders/new/page';

const page = () => (
  <ToastProvider>
    <NewOrderPage />
  </ToastProvider>
);

afterEach(() => cleanup());

describe('phone order: delivery fee override', () => {
  it('a store admin has the field', () => {
    state.role = 'store_admin';
    render(page());
    expect(screen.getByText('shippingSection.overrideLabel')).toBeTruthy();
  });

  it('staff do not', () => {
    state.role = 'staff';
    render(page());
    expect(screen.queryByText('shippingSection.overrideLabel')).toBeNull();
  });
});
