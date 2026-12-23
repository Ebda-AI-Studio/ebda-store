/** Rows 3791 and 3813: internal words that reached the merchant's screen. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { customerFullName, gatewayTransactionId } from './people';

const store = join(__dirname, '../app/stores/[id]');
const read = (p: string) => readFileSync(join(store, p), 'utf8');

describe('customerFullName', () => {
  it('names an erased person in the screen language, under either stored name', () => {
    for (const firstName of ['Deleted', 'Erased']) {
      expect(customerFullName({ firstName, lastName: 'User' }, 'عميل محذوف')).toBe('عميل محذوف');
    }
  });
  it('leaves every other name alone', () => {
    expect(customerFullName({ firstName: 'Mona', lastName: 'Ali' }, 'x')).toBe('Mona Ali');
    expect(customerFullName({ firstName: 'Deleted', lastName: 'Scenes' }, 'x')).toBe(
      'Deleted Scenes'
    );
  });
  it('is what these screens ask', () => {
    for (const file of [
      'analytics/_components/RecentOrdersCard.tsx',
      'orders/[orderId]/_components/DeliveryCard.tsx',
      'returns/_components/ReturnsTable.tsx',
      'returns/_components/ReturnDetailsDrawer.tsx',
      'reviews/page.tsx',
      'wallet/page.tsx',
      'orders/_components/OrdersTable.tsx',
      'orders/[orderId]/_components/CustomerCard.tsx',
      'loyalty/_components/MembersTable.tsx',
      'loyalty/_components/AwardPointsModal.tsx',
      'loyalty/transactions/page.tsx',
      'abandoned-carts/_components/AbandonedCartsTable.tsx',
      'payment-abandonments/_components/AbandonmentsTable.tsx',
      'wholesale-applications/page.tsx',
      'customers/[customerKey]/page.tsx',
    ]) {
      expect(read(file), file).toContain('useCustomerName()');
    }
  });
});

describe('an erased account elsewhere', () => {
  it('is named by the label on the super-admin dashboard', () => {
    const dashboard = readFileSync(join(__dirname, '../app/_components/RecentOrders.tsx'), 'utf8');
    expect(dashboard).toContain('customerName(order.customer)');
  });
  it('is greeted by no name on WhatsApp', () => {
    expect(read('orders/[orderId]/_components/CustomerCard.tsx')).toContain(
      "customerFullName(customer, '')"
    );
    expect(read('orders/[orderId]/_components/DeliveryCard.tsx')).toContain(
      "customerFullName(order.customer, '')"
    );
  });
});

describe('gatewayTransactionId', () => {
  it('keeps a gateway id and drops our own InstaPay key, which is not one', () => {
    expect(gatewayTransactionId('txn_123')).toBe('txn_123');
    expect(gatewayTransactionId('instapay_0d3f:instapay')).toBeNull();
    expect(gatewayTransactionId(null)).toBeNull();
  });
  it('is what the payment card shows', () => {
    expect(read('orders/[orderId]/_components/PaymentCard.tsx')).toContain('gatewayTransactionId(');
  });
});
