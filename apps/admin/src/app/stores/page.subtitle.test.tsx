// @vitest-environment jsdom
/**
 * The Stores list tells a merchant how many stores THEY have, not "stores on the platform"; only the
 * platform owner sees the platform wording.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const auth = vi.hoisted(() => ({ role: 'owner' }));
const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}|${JSON.stringify(v)}` : k),
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ subtitle, children }: { subtitle?: string; children: ReactNode }) => (
    <div>
      <p data-testid="subtitle">{subtitle}</p>
      {children}
    </div>
  ),
}));
vi.mock('../../lib/api', () => api);
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));
vi.mock('./_components/useDeleteStore', () => ({
  useDeleteStore: () => ({ requestDelete: vi.fn(), dialog: null }),
}));
vi.mock('./_components/StoresFilters', () => ({ StoresFilters: () => null }));
vi.mock('./_components/StoresGrid', () => ({ StoresGrid: () => null }));
vi.mock('./_components/StoresTable', () => ({ StoresTable: () => null }));
vi.mock('./_components/StoresSkeleton', () => ({ StoresSkeleton: () => null }));
vi.mock('./_components/StoresEmpty', () => ({ StoresEmpty: () => null }));
vi.mock('./_components/StoresPagination', () => ({ StoresPagination: () => null }));

import StoresPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const open = async (role: string) => {
  auth.role = role;
  api.apiGet.mockResolvedValue({
    data: { stores: [{ id: 'a' }], pagination: { page: 1, limit: 10, total: 1, totalPages: 1 } },
  });
  render(<StoresPage />);
  await waitFor(() => expect(screen.getByTestId('subtitle').textContent).not.toBe(''));
  return screen.getByTestId('subtitle').textContent;
};

describe('Stores list subtitle', () => {
  it('a merchant sees their own count', async () => {
    expect(await open('owner')).toBe('subtitleCountOwn|{"count":1}');
  });
  it('the platform owner sees the platform wording', async () => {
    expect(await open('super_admin')).toBe('subtitleCount|{"count":1}');
  });
});
