// @vitest-environment jsdom
/** The hand-sent WhatsApp message carries the shopper's private status link; no link when the phone cannot be messaged. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('@/hooks/useCurrentStore', () => ({
  useCurrentStore: () => ({ store: { name: 'Nile', nameAr: 'النيل', settings: {} } }),
}));

import { useMessageCustomerHref } from './useMessageCustomer';

function Probe({ id, phone }: { id: string; phone: string }) {
  const href = useMessageCustomerHref(
    { id, storeId: 's1', orderNumber: 'EB-1', status: 'confirmed', locale: 'ar' },
    phone,
    'منى'
  );
  return <a data-testid="wa" href={href ?? undefined} />;
}
const text = () => decodeURIComponent(screen.getByTestId('wa').getAttribute('href') ?? '');

beforeEach(() => {
  apiGet.mockResolvedValue({ data: { url: 'https://nile.ebda.app/o/abc.def' }, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useMessageCustomerHref', () => {
  it('adds the status link once the API has signed it', async () => {
    render(<Probe id="o-1" phone="01012345678" />);
    await waitFor(() => expect(text()).toContain('https://nile.ebda.app/o/abc.def'));
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/orders/o-1/status-link');
  });

  it('an order whose phone cannot be messaged asks for no link', () => {
    render(<Probe id="o-2" phone="abc" />);
    expect(apiGet).not.toHaveBeenCalled();
    expect(screen.getByTestId('wa').getAttribute('href')).toBeNull();
  });

  it('no link from the API: the message goes without one', async () => {
    apiGet.mockResolvedValue({ data: { url: null }, error: null });
    render(<Probe id="o-3" phone="01012345678" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(text()).not.toContain('/o/');
    expect(text()).toContain('طلبك رقم #EB-1');
  });
});
