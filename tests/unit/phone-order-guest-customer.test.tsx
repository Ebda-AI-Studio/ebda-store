// @vitest-environment jsdom
/**
 * A phone order for a picked past GUEST: the guest has no account id, so the order must send NO customerId (the API takes
 * a UUID or nothing, and refused `null` with 400), while their name and phone still travel on the delivery address.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  guest: true,
  sent: [] as Array<Record<string, unknown>>,
  pickerText: '',
}));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true, rich: (k: string) => k });
  return { useTranslations: () => t, useLocale: () => 'ar' };
});
vi.mock('next/navigation', () => {
  const params = { id: 's1' };
  const router = { push: () => {}, refresh: () => {} };
  return { useParams: () => params, useRouter: () => router };
});
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: async () => ({ data: null, error: null }),
  apiPost: async (url: string, body: Record<string, unknown>) => {
    if (url.endsWith('/orders/admin')) state.sent.push(JSON.parse(JSON.stringify(body)));
    return { data: { order: { id: 'o1', orderNumber: '1' } }, error: null };
  },
}));
vi.mock('../../apps/admin/src/lib/auth', () => ({
  useAuth: () => ({ user: { role: 'store_admin' } }),
}));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// each picker is a button that picks its one result
vi.mock('../../apps/admin/src/components/SearchPicker', () => ({
  SearchPicker: ({
    placeholder,
    onPick,
    value,
  }: {
    placeholder: string;
    onPick: (item: unknown) => void;
    value?: string;
  }) => {
    const isCustomer = placeholder === 'customerSection.searchPlaceholder';
    if (isCustomer) state.pickerText = value ?? '';
    return (
      <button
        type="button"
        onClick={() =>
          onPick(
            isCustomer
              ? {
                  id: state.guest ? 'guest:abc' : '11111111-1111-4111-8111-111111111111',
                  isGuest: state.guest,
                  firstName: 'Mona',
                  lastName: 'Ali',
                  email: 'mona@example.com',
                  phone: '01000000000',
                }
              : { id: 'p1', name: 'Scarf', price: 100 }
          )
        }
      >
        {placeholder}
      </button>
    );
  },
}));

import { ToastProvider } from '@ebda/ui';
import NewOrderPage from '../../apps/admin/src/app/stores/[id]/orders/new/page';

async function placeFor(guest: boolean) {
  state.guest = guest;
  state.sent.length = 0;
  render(
    <ToastProvider>
      <NewOrderPage />
    </ToastProvider>
  );
  fireEvent.click(screen.getByText('customerSection.existingTab'));
  fireEvent.click(screen.getByText('customerSection.searchPlaceholder'));
  fireEvent.click(screen.getByText('productsSection.searchPlaceholder'));
  await waitFor(() =>
    expect(screen.getByText('footer.placeOrder').closest('button')?.disabled).toBe(false)
  );
  fireEvent.click(screen.getByText('footer.placeOrder'));
  await waitFor(() => expect(state.sent).toHaveLength(1));
  return state.sent[0];
}

afterEach(() => cleanup());

describe('phone order: a customer picked from search', () => {
  it('a past guest: no customerId is sent, and their name and phone go on the order', async () => {
    const body = await placeFor(true);
    expect(body).not.toHaveProperty('customerId');
    expect(body.shippingAddress).toMatchObject({
      firstName: 'Mona',
      lastName: 'Ali',
      phone: '01000000000',
    });
  });

  it('the guest mark in the search box is translated, never the English word', async () => {
    await placeFor(true);
    expect(state.pickerText).toContain('(customerSection.guestBadge)');
    expect(state.pickerText).not.toContain('(guest)');
  });

  async function typeByHand(tab: string) {
    state.sent.length = 0;
    render(
      <ToastProvider>
        <NewOrderPage />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText(tab));
    fireEvent.change(screen.getByLabelText('customerSection.firstNameLabel'), {
      target: { value: 'Mona' },
    });
    fireEvent.change(screen.getByLabelText('customerSection.phoneLabel'), {
      target: { value: '01000000000' },
    });
    fireEvent.click(screen.getByText('productsSection.searchPlaceholder'));
    await waitFor(() =>
      expect(screen.getByText('footer.placeOrder').closest('button')?.disabled).toBe(false)
    );
    fireEvent.click(screen.getByText('footer.placeOrder'));
  }

  it('existing tab with nobody picked: no order, and the screen says to pick or to switch tabs', async () => {
    await typeByHand('customerSection.existingTab');
    expect(await screen.findByText('errors.pickCustomer')).toBeTruthy();
    expect(state.sent).toHaveLength(0);
  });

  it('a guest typed on purpose on the guest tab is placed as before', async () => {
    await typeByHand('customerSection.guestTab');
    await waitFor(() => expect(state.sent).toHaveLength(1));
    expect(state.sent[0]).not.toHaveProperty('customerId');
  });

  it('a registered customer is still linked by id', async () => {
    const body = await placeFor(false);
    expect(body.customerId).toBe('11111111-1111-4111-8111-111111111111');
  });
});
