// @vitest-environment jsdom
/**
 * Super-admin user edit: the role select shows the user's REAL role. A staff user used to render as "customer" (the select had
 * no staff option, so the browser fell back to the first one) and Save re-sent role=customer, demoting them. Now: staff renders
 * as staff, `role` is sent only when the super admin changed it, and an unsupported role renders as unknown and is locked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut, apiDelete } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ apiGet, apiPut, apiDelete }));
vi.mock('../../../lib/api', () => ({ apiGet, apiPut, apiDelete }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'u1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/components/ui/Button', () => ({
  Button: ({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
}));
vi.mock('@/i18n/useT', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key });
  return { useT: () => t };
});
vi.mock('@/components/OrderStatusBadge', () => ({ OrderStatusBadge: () => null }));
vi.mock('../../../components/legal/LegalAcceptancesPanel', () => ({
  LegalAcceptancesPanel: () => null,
}));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import UserDetailPage from './page';

const user = (role: string) => ({
  id: 'u1',
  email: 'sara@x.test',
  firstName: 'Sara',
  lastName: 'Staff',
  role,
  status: 'active',
  isActive: true,
  createdAt: '2026-02-01T00:00:00Z',
  lastLoginAt: null,
});

const roleSelect = () =>
  (screen.getAllByRole('combobox') as HTMLSelectElement[]).find(s =>
    Array.from(s.options).some(o => o.value === 'store_admin')
  )!;

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('super-admin user edit: role', () => {
  it('a staff user renders as staff, not customer', async () => {
    apiGet.mockResolvedValue({ data: { user: user('staff') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    expect(roleSelect().value).toBe('staff');
    expect(Array.from(roleSelect().selectedOptions).map(o => o.textContent)).toEqual([
      'roleOptions.staff',
    ]);
  });

  it('a name-only save does not put `role` in the request body', async () => {
    apiGet.mockResolvedValue({ data: { user: user('staff') }, error: null });
    apiPut.mockResolvedValue({ data: { user: user('staff') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sarah' } });
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    const body = apiPut.mock.calls[0][1] as Record<string, unknown>;
    expect(body.firstName).toBe('Sarah');
    expect('role' in body).toBe(false);
    expect('status' in body).toBe(false);
  });

  it('a name-only save sends only names + the loaded e-mail and never asks for a step-up itself (the server decides)', async () => {
    const stepUp = await import('../../../lib/step-up');
    const ask = vi.spyOn(stepUp, 'requestStepUp');
    apiGet.mockResolvedValue({ data: { user: user('staff') }, error: null });
    apiPut.mockResolvedValue({ data: { user: user('staff') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sarah' } });
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(Object.keys(apiPut.mock.calls[0][1] as object).sort()).toEqual([
      'email',
      'firstName',
      'lastName',
    ]);
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    ask.mockRestore();
  });

  it('an actual role change is sent', async () => {
    apiGet.mockResolvedValue({ data: { user: user('customer') }, error: null });
    apiPut.mockResolvedValue({ data: { user: user('store_admin') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    fireEvent.change(roleSelect(), { target: { value: 'store_admin' } });
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect((apiPut.mock.calls[0][1] as Record<string, unknown>).role).toBe('store_admin');
  });

  it('an unsupported role renders as unknown (never customer), locks the select, and never sends role', async () => {
    apiGet.mockResolvedValue({ data: { user: user('owner') }, error: null });
    apiPut.mockResolvedValue({ data: { user: user('owner') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    const sel = roleSelect();
    expect(sel.disabled).toBe(true);
    expect(sel.value).toBe('unknown');
    expect(sel.value).not.toBe('customer');
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sarah' } });
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect('role' in (apiPut.mock.calls[0][1] as Record<string, unknown>)).toBe(false);
  });
});

describe('super-admin user edit: account status', () => {
  const statusSelect = () =>
    (screen.getAllByRole('combobox') as HTMLSelectElement[]).find(s =>
      Array.from(s.options).some(o => o.value === 'suspended')
    )!;

  const stored = { ...user('customer'), status: 'pending', isActive: false };

  it('an unsupported stored status renders as unknown (never active) and a name save leaves it alone', async () => {
    apiGet.mockResolvedValue({ data: { user: stored }, error: null });
    apiPut.mockResolvedValue({ data: { user: stored }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    expect(statusSelect().value).toBe('unknown');
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sarah' } });
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(apiPut.mock.calls[0][1]).not.toHaveProperty('status');
    expect(apiPut.mock.calls[0][1]).not.toHaveProperty('isActive');
  });

  it('the super admin can still set one of the three over an unsupported status', async () => {
    apiGet.mockResolvedValue({ data: { user: stored }, error: null });
    apiPut.mockResolvedValue({ data: { user: stored }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    fireEvent.change(statusSelect(), { target: { value: 'suspended' } });
    expect(statusSelect().value).toBe('suspended');
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(apiPut.mock.calls[0][1]).toHaveProperty('status', 'suspended');
  });

  it('a supported status stays editable', async () => {
    apiGet.mockResolvedValue({ data: { user: user('customer') }, error: null });
    render(<UserDetailPage />);
    await screen.findByText('editUser');
    expect(statusSelect().value).toBe('active');
  });
});

describe('super-admin user profile: registered phone', () => {
  const registeredPhone = '+12025550143';

  it('shows it read-only and keeps it visible after an unrelated save', async () => {
    apiGet.mockResolvedValue({
      data: { user: { ...user('store_admin'), registeredPhone } },
      error: null,
    });
    apiPut.mockResolvedValue({ data: { user: user('store_admin') }, error: null });
    render(<UserDetailPage />);
    const phone = await screen.findByText(registeredPhone);
    expect(phone.getAttribute('dir')).toEqual('ltr');
    expect(screen.queryByDisplayValue(registeredPhone)).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sarah' } });
    fireEvent.click(screen.getByText('save'));
    await screen.findByText('updateSuccess');
    expect(screen.getByText(registeredPhone)).toBeTruthy();
    expect(apiPut.mock.calls[0][1]).not.toHaveProperty('registeredPhone');
  });

  it.each([
    [null, 'phoneNotProvided'],
    [undefined, 'phoneUnavailable'],
  ])('shows the correct fallback when the phone is %s', async (value, label) => {
    apiGet.mockResolvedValue({
      data: { user: { ...user('store_admin'), registeredPhone: value } },
      error: null,
    });
    render(<UserDetailPage />);
    expect(await screen.findByText(label)).toBeTruthy();
  });
});
