/** Row 3813: the staff order card printed our own InstaPay key ("instapay_<id>:instapay") as a transaction number. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayTransactionId, isErasedPerson } from '../../packages/shared/src/people';

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');

describe('internal keys', () => {
  it('are not transaction numbers', () => {
    expect(gatewayTransactionId('txn_1')).toBe('txn_1');
    expect(gatewayTransactionId('instapay_0d3f:instapay')).toBeNull();
    expect(gatewayTransactionId('cod_0d3f')).toBeNull();
  });
  it('are filtered on both invoices', () => {
    const invoice = read('apps/api/src/services/invoice.service.ts');
    expect(invoice.match(/gatewayTransactionId\(payment\.transactionId\)/g)).toHaveLength(2);
  });
  it('are filtered on the shopper page and the staff card', () => {
    expect(read('apps/web/src/app/account/orders/[id]/OrderDetailClient.tsx')).toContain(
      'gatewayTransactionId(payment.transactionId)'
    );
    expect(read('apps/orders/src/app/orders/[orderId]/_components/PaymentCard.tsx')).toContain(
      'gatewayTransactionId(detailPayment?.transactionId)'
    );
  });
});

describe('an erased person', () => {
  it('is recognised under both stored names', () => {
    expect(isErasedPerson({ firstName: 'Deleted', lastName: 'User' })).toBe(true);
    expect(isErasedPerson({ firstName: 'Erased', lastName: 'User' })).toBe(true);
    expect(isErasedPerson({ firstName: 'Erased', lastName: 'Tapes' })).toBe(false);
  });
});
