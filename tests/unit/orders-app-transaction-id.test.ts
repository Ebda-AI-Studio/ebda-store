/** Row 3813: the staff order card printed our own InstaPay key ("instapay_<id>:instapay") as a transaction number. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('shopper order page', () => {
  it('never shows the internal InstaPay key', () => {
    const page = readFileSync(
      join(__dirname, '../../apps/web/src/app/account/orders/[id]/OrderDetailClient.tsx'),
      'utf8'
    );
    expect(page).toContain("!payment.transactionId.startsWith('instapay_')");
  });
});

describe('staff payment card', () => {
  it('never shows the internal InstaPay key', () => {
    const card = readFileSync(
      join(__dirname, '../../apps/orders/src/app/orders/[orderId]/_components/PaymentCard.tsx'),
      'utf8'
    );
    expect(card).toContain("!detailPayment.transactionId.startsWith('instapay_')");
  });
});
