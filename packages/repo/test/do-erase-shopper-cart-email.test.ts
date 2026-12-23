// An address typed at checkout for cart reminders is stored on the cart, also when the cart has no account. Closing an account whose
// e-mail is PROVEN erases that address from every cart of the store. An unproven one can be another person's, so it selects nothing.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { eraseShopper } from '../src/do/erase-shopper';
import { ensureCustomerAuthSchema } from '../src/do/customer-auth';
import { ensureReceiptSchema } from '../src/do/instapay-receipts';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

const NOW = 1_700_000_000_000;

function world() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureCustomerAuthSchema(db);
  ensureReceiptSchema(db);
  const cart = (id: string, email: string) => {
    raw
      .prepare(
        `INSERT INTO carts (id, store_id, session_id, guest_email, guest_email_consent_at) VALUES (?, 's1', ?, ?, ?)`
      )
      .run(id, `sess-${id}`, email, NOW);
    raw
      .prepare(
        `INSERT INTO abandoned_carts (id, store_id, cart_id, session_id, customer_email, cart_total, cart_item_count, cart_items)
         VALUES (?, 's1', ?, ?, ?, 100, 1, '[]')`
      )
      .run(`ab-${id}`, id, `sess-${id}`, email);
  };
  const read = (id: string) => ({
    cart: raw
      .prepare('SELECT guest_email AS email, guest_email_consent_at AS at FROM carts WHERE id = ?')
      .get(id),
    abandoned: raw
      .prepare(
        'SELECT customer_email AS email, cart_total AS total FROM abandoned_carts WHERE id = ?'
      )
      .get(`ab-${id}`),
  });
  const erase = (emailVerified: boolean) =>
    eraseShopper(db, {
      storeId: 's1',
      userId: 'a',
      role: 'customer',
      email: 'A@x.co',
      emailVerified,
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: 'a',
      capWindowMs: 1000,
      now: NOW,
    });
  return { cart, read, erase };
}

const KEPT = (email: string) => ({
  cart: { email, at: NOW },
  abandoned: { email, total: 100 },
});

describe('the reminder address on a cart without an account', () => {
  it('goes when the account proved that e-mail; the cart and other addresses stay', () => {
    const w = world();
    w.cart('mine', 'a@x.co');
    w.cart('other', 'b@x.co');
    w.erase(true);
    expect(w.read('mine')).toEqual({
      cart: { email: null, at: null },
      abandoned: { email: null, total: 100 },
    });
    expect(w.read('other')).toEqual(KEPT('b@x.co'));
  });

  it('stays when the e-mail was never proven', () => {
    const w = world();
    w.cart('mine', 'a@x.co');
    w.erase(false);
    expect(w.read('mine')).toEqual(KEPT('a@x.co'));
  });
});
