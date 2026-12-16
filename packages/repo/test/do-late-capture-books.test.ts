// COD-SWITCH-1216, review of #1513: the books of an order whose old online link took a LATE capture that the merchant then
// refunded from the provider dashboard. The story: a 1000 EGP order, the card is declined, the merchant sets cash, the customer
// pays the OLD link anyway (held + alerted), the merchant refunds that 1000 at the provider, the order is delivered and the
// courier collects the cash. The late capture and its refund live in the closed link's metadata and events ONLY: no order-level
// reader may count them. node:sqlite on the real StoreDO schema.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { placeOrder } from '../src/do/checkout';
import {
  applyPaymentEvent,
  createPayment,
  ensurePaymentSchema,
  type PaymentWebhookInput,
} from '../src/do/payments';
import { refundableBalance } from '../src/do/refundable';
import { refundOrder } from '../src/do/refund';
import { refundOverchargeSweepOp } from '../src/do/refund-reconcile';
import { postOrderSaleJournal } from '../src/do/ledger';
import { orderNetRevenueSql, refundJoinsSql } from '../src/revenue';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const COA: Array<[string, string, string]> = [
  ['1000', 'Cash Online', 'asset'],
  ['1020', 'Cash COD', 'asset'],
  ['1200', 'Inventory', 'asset'],
  ['2100', 'Tax Payable', 'liability'],
  ['2150', 'Wallet', 'liability'],
  ['4000', 'Sales', 'revenue'],
  ['4010', 'Shipping Income', 'revenue'],
  ['4090', 'Sales returns', 'revenue'],
  ['5000', 'COGS', 'expense'],
];
const wh = (
  o: Partial<PaymentWebhookInput> & Pick<PaymentWebhookInput, 'providerRef' | 'eventId' | 'kind'>
): PaymentWebhookInput => ({ storeId: 's1', provider: 'paymob', now: NOW, ...o });

async function story(opts: { accounting?: boolean } = {}) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensurePaymentSchema(db);
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  const one = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as any;
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('sku', 's1', 'Widget', 'widget', 100000, 20, 'active', 40000)`
  );
  if (opts.accounting) {
    raw.exec(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1)`);
    for (const [c, n, t] of COA)
      raw
        .prepare(
          `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, 's1', ?, ?, ?, 1)`
        )
        .run(`a${c}`, c, n, t);
  }
  const o = placeOrder(db, {
    storeId: 's1',
    lines: [{ productId: 'sku', quantity: 1 }],
    shippingAddress: { phone: '01000000001' },
    idempotencyKey: 'k1',
    now: NOW,
  });
  // 1. the card is declined
  createPayment(db, {
    storeId: 's1',
    orderId: o.orderId,
    provider: 'paymob',
    amount: o.total,
    transactionId: 'T-OLD',
    now: NOW,
  });
  await applyPaymentEvent(
    db,
    wh({ providerRef: 'T-OLD', eventId: 'declined', kind: 'payment', status: 'failed' })
  );
  // 2. the merchant sets cash (closes the declined link)
  const cash = createPayment(db, {
    storeId: 's1',
    orderId: o.orderId,
    provider: 'cod',
    method: 'cod',
    amount: o.total,
    now: NOW,
  });
  // 3. the customer pays the OLD link anyway: held, alerted
  const held = await applyPaymentEvent(
    db,
    wh({
      providerRef: 'T-OLD',
      eventId: 'late-capture',
      kind: 'payment',
      status: 'completed',
      amount: o.total,
      currency: 'EGP',
    })
  );
  // 4. the merchant refunds that money from the provider dashboard
  const refunded = await applyPaymentEvent(
    db,
    wh({
      providerRef: 'T-OLD',
      eventId: 'late-refund',
      kind: 'refund',
      refund: { refundId: 'R-LATE', status: 'completed', amount: o.total },
    })
  );
  // 5. delivered, the courier collects the cash
  raw.exec(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ${NOW}, updated_at = ${NOW}`
  );
  raw.prepare(`UPDATE payments SET status = 'completed' WHERE id = ?`).run(cash.paymentId);
  return { raw, db, q, one, o, cash, held, refunded };
}

describe('a refunded late capture never reaches the order books (COD-SWITCH-1216)', () => {
  it('the closed link keeps status cancelled and refunded_amount 0; the capture and its refund are in its metadata and events', async () => {
    const s = await story();
    expect(s.held.outcome).toBe('held');
    expect(s.refunded.outcome).toBe('applied');
    const row = s.one(
      "SELECT status st, refunded_amount a, metadata m FROM payments WHERE provider = 'paymob'"
    );
    expect(row.st).toBe('cancelled');
    expect(row.a).toBe(0);
    expect(JSON.parse(row.m)).toMatchObject({
      lateCaptureMinor: s.o.total,
      lateCaptureRefundedMinor: s.o.total,
      lateCaptureRefunded: true,
    });
    expect(
      s.q("SELECT id FROM payment_events WHERE event_type = 'late_capture_refunded'")
    ).toHaveLength(1);
  });

  it('refundable balance and revenue are the order total (the 1000 EGP is not counted as refunded)', async () => {
    const s = await story();
    expect(refundableBalance(s.db, 's1', s.o.orderId).refundable).toBe(s.o.total);
    const net = s.one(
      `SELECT ${orderNetRevenueSql('o', 'sqlite')} AS net FROM orders o ${refundJoinsSql('o', 'sqlite')} WHERE o.id = ?`,
      s.o.orderId
    );
    expect(net.net).toBe(s.o.total);
  });

  it('a later real cash refund of half works (no REFUND_EXCEEDS_ORDER), and the overcharge sweep raises no false alarm', async () => {
    const s = await story();
    expect(() =>
      refundOrder(s.db, {
        storeId: 's1',
        orderId: s.o.orderId,
        amount: Math.floor(s.o.total / 2),
        refundKey: 'later-cash-return',
        now: NOW + 1000,
      })
    ).not.toThrow();
    const sweep = refundOverchargeSweepOp(s.db, 's1', NOW + 2000);
    expect(sweep.found).toBe(0);
    expect(sweep.errors).toEqual([]);
  });

  it('a redelivered refund is idempotent and adds nothing', async () => {
    const s = await story();
    await applyPaymentEvent(
      s.db,
      wh({
        providerRef: 'T-OLD',
        eventId: 'late-refund-again',
        kind: 'refund',
        refund: { refundId: 'R-LATE', status: 'completed', amount: s.o.total },
      })
    );
    const m = JSON.parse(
      s.one("SELECT metadata m FROM payments WHERE provider = 'paymob'").m as string
    );
    expect(m.lateCaptureRefundedMinor).toBe(s.o.total);
    expect(
      s.q("SELECT id FROM payment_events WHERE event_type = 'late_capture_refunded'")
    ).toHaveLength(1);
  });

  it('with accounting on, the cash sale is debited to the COD account, never the provider clearing account', async () => {
    const s = await story({ accounting: true });
    const posted = postOrderSaleJournal(s.db, { storeId: 's1', orderId: s.o.orderId, now: NOW });
    expect(posted.posted).toBe(true);
    const debits = s.q(
      `SELECT a.code AS code, SUM(l.debit) AS d FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         JOIN accounts a ON a.id = l.account_id WHERE e.store_id = 's1' AND e.source = 'order' AND l.debit > 0 GROUP BY a.code`
    );
    expect(debits.map(d => d.code)).toContain('1020');
    expect(debits.map(d => d.code)).not.toContain('1000');
  });
});
