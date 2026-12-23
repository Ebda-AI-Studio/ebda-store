// @vitest-environment jsdom
/** The shopper's own checkout note is on the order page once: in NotesCard, not again in DeliveryCard. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { OrderDetail } from '@/lib/orders';

vi.mock('@/contexts/LanguageContext', () => {
  const echo: unknown = new Proxy({}, { get: (_t, key) => String(key) });
  return { useLanguage: () => ({ t: { detail: echo }, locale: 'en' }) };
});

import { DeliveryCard } from './DeliveryCard';
import { NotesCard } from './NotesCard';

afterEach(() => cleanup());

const order = (address: Record<string, unknown> = {}) =>
  ({
    id: 'o1',
    storeId: 's1',
    orderNumber: 'ORD-1',
    items: [],
    customerNotes: 'ring twice',
    shippingAddress: { firstName: 'Mona', lastName: 'Adel', phone: '01000000001', ...address },
  }) as unknown as OrderDetail;

it('shows the note once', () => {
  render(
    <>
      <DeliveryCard order={order()} />
      <NotesCard order={order()} />
    </>
  );
  expect(screen.getAllByText('ring twice')).toHaveLength(1);
});

it("keeps the address's own note in the delivery card", () => {
  render(<DeliveryCard order={order({ notes: 'second door' })} />);
  expect(screen.getByText('second door')).toBeTruthy();
});
