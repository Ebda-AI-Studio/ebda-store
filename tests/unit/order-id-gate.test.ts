import { describe, expect, it } from 'vitest';
import { isOrderId } from '../../apps/admin/src/lib/order-id';

describe('order page id gate (STORE-QA-33)', () => {
  it('a uuid is an order id; a guessed sub-path or nothing is not', () => {
    expect(isOrderId('3f2a9c1e-5b7d-4e21-9a0c-1d2e3f4a5b6c')).toBe(true);
    expect(isOrderId('3F2A9C1E-5B7D-4E21-9A0C-1D2E3F4A5B6C')).toBe(true);
    // the printed order number still opens an order
    for (const ok of ['EB-1234', 'ORD-20240101-0007', '1042']) expect(isOrderId(ok)).toBe(true);
    for (const bad of ['invoices', 'new', 'packing-slip', 'a/b', '', undefined, null])
      expect(isOrderId(bad as string | undefined)).toBe(false);
  });
});
