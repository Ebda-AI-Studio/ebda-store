import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import {
  postEntry,
  postOrderSaleJournal,
  reverseEntry,
} from '../../../packages/repo/src/do/ledger';
import { runStockOp } from '../../../packages/repo/src/do/stock-ops';
import type { SyncSql } from '../../../packages/repo/src/do/sync-sql';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Row 629 on REAL workerd (StoreDO SQLite): a card company's payout is recorded as one balanced entry, the same file twice changes
// nothing, nothing in it is dropped, an undo leaves no trace in the balances, and another store is never read or written.
// Every figure is made up. Sales are booked by the store's own posting, so the caps are tested against real books entries.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.stockOp(store, name, encodeRpc(args))) as Answer;
const val = <T>(a: Answer): T => {
  if (!a.ok) throw new Error(`op failed: ${a.code}`);
  return decodeRpc<T>(a.json);
};
const sql = <T = Record<string, unknown>>(stub: Stub, text: string, ...p: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]);
const books = <T>(stub: Stub, fn: (db: SyncSql) => T) =>
  runInDurableObject(stub, (_i, s) => fn(doSyncSql(s.storage)));

const CODES = ['1000', '1010', '1020', '1030', '1200', '2100', '4000', '4010', '5000'];

async function seed(store: string, opts: { accounting?: boolean } = {}) {
  const stub = stubFor(store);
  await op(stub, store, 'setProduct', { productId: 'nope', quantity: 0 }); // starts the store's schema
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, ?)`,
      store,
      opts.accounting === false ? 0 : 1
    );
    for (const code of CODES)
      s.storage.sql.exec(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, 'asset', 1)`,
        `${store}-${code}`,
        store,
        code,
        code
      );
  });
  return stub;
}

let orderNo = 1000;
/** A paid order with one or more Kashier payments. `payments.transaction_id` holds our merchant order id, as in production. */
async function paidOrder(
  stub: Stub,
  store: string,
  id: string,
  total: number,
  o: { links?: number[]; refs?: string[]; provider?: string; book?: boolean; status?: string } = {}
) {
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES (?, ?, ?, 'delivered', 'paid', ?, ?, '{}', '{}')`,
      id,
      store,
      String(++orderNo),
      total,
      total
    );
    for (const [i, amount] of (o.links ?? [total]).entries())
      s.storage.sql.exec(
        `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id) VALUES (?, ?, ?, ?, ?, ?)`,
        `${id}-p${i}`,
        id,
        o.provider ?? 'kashier',
        o.status ?? 'completed',
        amount,
        o.refs?.[i] ?? `M-${id}-${i}`
      );
  });
  if (o.book !== false)
    expect(
      await books(stub, db => postOrderSaleJournal(db, { storeId: store, orderId: id }))
    ).toMatchObject({ posted: true });
}

type L = {
  kind: string;
  orderRef?: string | null;
  transactionRef?: string | null;
  gross?: number | null;
  fee?: number | null;
  problem?: string;
};
const payout = (ref: string, lines: L[], over: Record<string, unknown> = {}) => ({
  provider: 'kashier',
  payoutRef: ref,
  payoutDate: new Date('2026-12-01T00:00:00Z'),
  currency: 'EGP',
  reportedNet: null,
  // the op caps contentHash at 128 chars (str(a.contentHash, 'contentHash')): a real reader sends a digest, so the fixture does too
  contentHash: `h-${ref}-${JSON.stringify(lines)}`.slice(0, 128),
  format: 'test-made-up',
  formatVerified: false,
  confirmSeparate: [] as string[],
  userId: 'u-admin',
  lines: lines.map((l, i) => {
    const gross = l.gross === undefined ? 0 : l.gross;
    const fee = l.fee === undefined ? 0 : l.fee;
    return {
      lineNo: i + 1,
      kind: l.kind,
      orderRef: l.orderRef ?? null,
      transactionRef: l.transactionRef ?? null,
      gross,
      fee,
      net: gross === null || fee === null ? null : gross - fee,
      problem: l.problem,
    };
  }),
  ...over,
});
const imp = async (stub: Stub, store: string, p: ReturnType<typeof payout>) =>
  val<any>(await op(stub, store, 'importGatewayPayout', p));
const undo = (stub: Stub, store: string, payoutId: string) =>
  op(stub, store, 'undoGatewayPayout', { payoutId, reason: 'wrong file', userId: 'u-admin' });

const bal = async (stub: Stub, store: string, code: string) =>
  (
    await sql<{ b: number }>(
      stub,
      `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.store_id = ? AND a.code = ?`,
      store,
      code
    )
  )[0].b;
const balances = async (stub: Stub, store: string) => ({
  bank: await bal(stub, store, '1030'),
  fees: await bal(stub, store, '5810'),
  card: await bal(stub, store, '1010'),
  parked: await bal(stub, store, '2170'),
});
const entries = async (stub: Stub) =>
  (
    await sql<{ n: number }>(
      stub,
      `SELECT COUNT(*) AS n FROM journal_entries WHERE source = 'gateway_payout'`
    )
  )[0].n;
const allBalanced = async (stub: Stub) =>
  expect(
    await sql(
      stub,
      `SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id GROUP BY e.id HAVING SUM(l.debit) <> SUM(l.credit)`
    )
  ).toEqual([]);
const reasons = async (stub: Stub, store: string, payoutId: string) =>
  val<any[]>(await op(stub, store, 'gatewayPayoutLines', { payoutId })).map(l => l.reviewReason);

describe('card payout: posting', () => {
  it('matches on OUR merchant order id, clears 1010, books the net on the bank and the fee on 5810', async () => {
    const s = 'gwp-post';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 100_000);
    await paidOrder(a, s, 'o2', 50_000);
    expect(await bal(a, s, '1010')).toBe(150_000);
    const r = await imp(
      a,
      s,
      payout('P1', [
        // Kashier's own transaction id is not the key and is unknown to us
        { kind: 'sale', orderRef: 'M-o1-0', transactionRef: 'TX-1', gross: 100_000, fee: 3_050 },
        { kind: 'sale', orderRef: 'M-o2-0', transactionRef: 'TX-2', gross: 50_000, fee: 1_675 },
      ])
    );
    expect(r).toMatchObject({ outcome: 'posted', net: 145_275, reviewCount: 0 });
    expect(await balances(a, s)).toEqual({ bank: 145_275, fees: 4_725, card: 0, parked: 0 });
    expect(await entries(a)).toBe(1);
    const [je] = await sql<any>(
      a,
      `SELECT posted_at, source_id FROM journal_entries WHERE source = 'gateway_payout'`
    );
    expect(je.posted_at).toBe(Date.parse('2026-12-01T00:00:00Z'));
    expect(je.source_id).toBe(`payout:${r.payoutId}`);
    await allBalanced(a);
  });

  it('the same payout twice changes nothing; the same reference with other lines is refused and changes nothing', async () => {
    const s = 'gwp-twice';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    const file = payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 300 }]);
    const first = await imp(a, s, file);
    const before = await balances(a, s);
    expect(await imp(a, s, file)).toMatchObject({ outcome: 'unchanged', payoutId: first.payoutId });
    const other = payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 200 }]);
    expect(await imp(a, s, other)).toMatchObject({
      outcome: 'conflict',
      payoutId: first.payoutId,
      fees: 300,
    });
    expect(await balances(a, s)).toEqual(before);
    expect(await entries(a)).toBe(1);
    expect(await sql(a, `SELECT 1 FROM gateway_payout_lines`)).toHaveLength(1);
  });

  it('a payment settled again in another payout waits on 2170, it does not clear 1010 twice', async () => {
    const s = 'gwp-again';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    const sale = { kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 };
    await imp(a, s, payout('P1', [sale]));
    const nextDay = {
      payoutDate: new Date('2026-12-02T00:00:00Z'),
      confirmSeparate: ['possible_duplicate'],
    };
    const r = await imp(a, s, payout('P2', [sale], nextDay));
    expect(r).toMatchObject({ salesApplied: 0, unappliedCredit: 10_000, reviewCount: 1 });
    expect(await balances(a, s)).toEqual({ bank: 20_000, fees: 0, card: 0, parked: -10_000 });
    expect(await reasons(a, s, r.payoutId)).toEqual(['more_than_the_open_sale']);
  });

  it('a disputed payment was still taken: its sale line clears', async () => {
    const s = 'gwp-disputed';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000, { status: 'disputed' });
    const r = await imp(a, s, payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }]));
    expect(r).toMatchObject({ salesApplied: 10_000, reviewCount: 0 });
  });

  it('two paid links on one order: the sale was booked once, so 1010 is cleared once', async () => {
    const s = 'gwp-two-links';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 100_000, { links: [100_000, 100_000] });
    const r = await imp(
      a,
      s,
      payout('P1', [
        { kind: 'sale', orderRef: 'M-o1-0', gross: 100_000 },
        { kind: 'sale', orderRef: 'M-o1-1', gross: 100_000 },
      ])
    );
    expect(r).toMatchObject({ salesApplied: 100_000, unappliedCredit: 100_000 });
    expect(await bal(a, s, '1010')).toBe(0);
  });

  it('keeps and shows what it cannot place: unknown payment, unknown kind, an unbooked sale, a reference on two payments', async () => {
    const s = 'gwp-unknown';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 7_000, { book: false });
    await paidOrder(a, s, 'o2', 5_000, { refs: ['SAME'] });
    await paidOrder(a, s, 'o3', 5_000, { refs: ['SAME'] });
    await paidOrder(a, s, 'o4', 4_000, { book: false, status: 'pending' });
    const r = await imp(
      a,
      s,
      payout('P1', [
        { kind: 'sale', orderRef: 'NOBODY', gross: 1_000 },
        { kind: 'unknown', gross: 200 },
        { kind: 'sale', orderRef: 'M-o1-0', gross: 7_000 },
        { kind: 'sale', orderRef: 'SAME', gross: 5_000 },
        { kind: 'sale', orderRef: 'M-o4-0', gross: 4_000 },
        { kind: 'adjustment', gross: -100 },
      ])
    );
    expect(r).toMatchObject({
      outcome: 'posted',
      salesApplied: 0,
      unappliedCredit: 17_200,
      unappliedDebit: 100,
      reviewCount: 6,
    });
    expect(await reasons(a, s, r.payoutId)).toEqual([
      'payment_not_found',
      'unknown_kind',
      'sale_not_in_books',
      'more_than_one_payment',
      'payment_not_taken',
      'adjustment',
    ]);
    expect(await balances(a, s)).toMatchObject({ bank: 17_100, card: 10_000, parked: -17_100 });
    const list = val<any>(await op(a, s, 'listGatewayPayouts', {}));
    expect(list).toMatchObject({ total: 1, held: 0, unappliedCredit: 17_200, unappliedDebit: 100 });
    // the courier sweep must not see these lines
    expect(await sql(a, `SELECT 1 FROM journal_lines WHERE ref_table = 'cod_remittances'`)).toEqual(
      []
    );
    await allBalanced(a);
  });

  it('a closed month: the entry lands on the first open instant', async () => {
    const s = 'gwp-closed';
    const a = await seed(s);
    const open = Date.parse('2026-12-10T22:00:00Z');
    await sql(
      a,
      `UPDATE store_config SET settings = ? WHERE store_id = ?`,
      JSON.stringify({ accountingLock: { through: '2026-12-10', untilMs: open } }),
      s
    );
    await imp(a, s, payout('P1', [{ kind: 'unknown', gross: 100 }]));
    const [je] = await sql<any>(
      a,
      `SELECT posted_at FROM journal_entries WHERE source = 'gateway_payout'`
    );
    expect(je.posted_at).toBe(open);
  });
});

describe('card payout: refunds', () => {
  /** a full refund as the store books it: the sale entry is reversed */
  const refundInBooks = (stub: Stub, store: string, orderId: string) =>
    books(stub, db => {
      const id = db.all(
        `SELECT id FROM journal_entries WHERE store_id = ? AND source = 'order' AND source_id = ?`,
        [store, orderId]
      )[0].id as string;
      return reverseEntry(db, { storeId: store, entryId: id, reason: 'refund' });
    });

  it('sale paid out first, refund in a later payout: 1010 is below zero in between and back at 0 after', async () => {
    const s = 'gwp-refund';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 40_000);
    await imp(a, s, payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 40_000 }]));
    await refundInBooks(a, s, 'o1');
    expect(await bal(a, s, '1010')).toBe(-40_000);
    const r = await imp(
      a,
      s,
      payout('P2', [{ kind: 'refund', orderRef: 'M-o1-0', gross: -40_000 }])
    );
    expect(r).toMatchObject({ net: -40_000, refundsApplied: 40_000, shortfall: 40_000 });
    // below zero: the bank did not move
    expect(await balances(a, s)).toEqual({ bank: 40_000, fees: 0, card: 0, parked: -40_000 });
    expect(val<any>(await op(a, s, 'listGatewayPayouts', {})).shortfallOpen).toBe(40_000);
    await paidOrder(a, s, 'o2', 90_000);
    await imp(
      a,
      s,
      payout('P3', [
        { kind: 'sale', orderRef: 'M-o2-0', gross: 90_000 },
        { kind: 'carry_over', gross: -40_000 },
      ])
    );
    expect(await balances(a, s)).toEqual({ bank: 90_000, fees: 0, card: 0, parked: 0 });
    expect(val<any>(await op(a, s, 'listGatewayPayouts', {})).shortfallOpen).toBe(0);
  });

  it('refund and sale in one payout, the sale entry already reversed: both clear, nothing is parked', async () => {
    const s = 'gwp-refund-same';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 40_000);
    await refundInBooks(a, s, 'o1');
    const r = await imp(
      a,
      s,
      payout('P1', [
        { kind: 'refund', orderRef: 'M-o1-0', gross: -40_000 },
        { kind: 'sale', orderRef: 'M-o1-0', gross: 40_000 },
      ])
    );
    expect(r).toMatchObject({ net: 0, salesApplied: 40_000, refundsApplied: 40_000 });
    expect(await balances(a, s)).toEqual({ bank: 0, fees: 0, card: 0, parked: 0 });
  });

  it('refunded in cash, then a chargeback: the card company owes nothing, so it waits for review and 1010 stays 0', async () => {
    const s = 'gwp-cash-chargeback';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 100_000);
    await imp(a, s, payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 100_000 }]));
    await refundInBooks(a, s, 'o1');
    // what `settleRefundTender` books for a refund paid out of the till
    await books(a, db =>
      postEntry(db, {
        storeId: s,
        source: 'order',
        sourceId: 'o1:refund-tender:1',
        lines: [
          { accountId: `${s}-1010`, debit: 100_000, credit: 0 },
          { accountId: `${s}-1020`, debit: 0, credit: 100_000 },
        ],
      })
    );
    await sql(
      a,
      `UPDATE payments SET refunded_amount = 100000, status = 'refunded' WHERE order_id = 'o1'`
    );
    expect(await bal(a, s, '1010')).toBe(0);
    const r = await imp(
      a,
      s,
      payout('P2', [{ kind: 'chargeback', orderRef: 'M-o1-0', gross: -100_000 }])
    );
    expect(r).toMatchObject({ refundsApplied: 0, unappliedDebit: 100_000 });
    expect(await bal(a, s, '1010')).toBe(0);
    expect(await reasons(a, s, r.payoutId)).toEqual(['chargeback_not_in_books']);
  });

  describe('the way out of 2170 for a parked chargeback', () => {
    /** order o1 paid 100_000 and settled in P1, then charged back in P2 with no refund in the books */
    const chargedBack = async (s: string) => {
      const a = await seed(s);
      await paidOrder(a, s, 'o1', 100_000);
      await imp(a, s, payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 100_000 }]));
      const line = { kind: 'chargeback', orderRef: 'M-o1-0', gross: -100_000 };
      const { payoutId } = await imp(a, s, payout('P2', [line]));
      const [l] = val<any[]>(await op(a, s, 'gatewayPayoutLines', { payoutId, onlyReview: true }));
      expect(l.open).toBe(-100_000);
      const args = { payoutId, lineId: l.id, reason: 'bank decision', userId: 'u-admin' };
      return {
        a,
        payoutId,
        args,
        line,
        settle: (as: string) => op(a, s, 'settleGatewayPayoutLine', { ...args, as }),
        unsettle: () => op(a, s, 'unsettleGatewayPayoutLine', args),
        review: async () => {
          const list = val<any>(await op(a, s, 'listGatewayPayouts', {}));
          return [
            list.unappliedDebit,
            list.payouts.find((p: any) => p.id === payoutId).reviewCount,
          ];
        },
      };
    };

    it('accepted as lost: 5920 takes it once, it leaves the review, and it can be taken back', async () => {
      const s = 'gwp-loss';
      const { a, settle, unsettle, review } = await chargedBack(s);
      const parked = await bal(a, s, '2170');
      expect(await review()).toEqual([100_000, 1]);
      expect(val<any>(await settle('loss'))).toMatchObject({ settled: 100_000, stillOpen: 0 });
      expect(await bal(a, s, '5920')).toBe(100_000);
      expect(await bal(a, s, '2170')).toBe(parked - 100_000);
      expect(await review()).toEqual([0, 0]);
      // twice changes nothing
      expect(val<any>(await settle('loss'))).toMatchObject({ settled: 0, entryId: null });
      expect(await bal(a, s, '5920')).toBe(100_000);
      expect(await bal(a, s, '1030')).toBe(100_000); // no money moved
      // the dispute is won later
      expect(val<any>(await unsettle())).toEqual({ reversed: 1 });
      expect(val<any>(await unsettle())).toEqual({ reversed: 0 });
      expect(await bal(a, s, '5920')).toBe(0);
      expect(await review()).toEqual([100_000, 1]);
      // and it can be settled again
      expect(val<any>(await settle('loss'))).toMatchObject({ settled: 100_000 });
      expect(await bal(a, s, '5920')).toBe(100_000);
      await allBalanced(a);
    });

    it('against a booked refund: refused before it is booked, then clears 1010 and uses the room up', async () => {
      const s = 'gwp-booked';
      const { a, settle, line, review } = await chargedBack(s);
      expect(await settle('booked')).toMatchObject({ ok: false, code: 'REFUND_NOT_IN_BOOKS' });
      await refundInBooks(a, s, 'o1');
      expect(await bal(a, s, '1010')).toBe(-100_000);
      expect(val<any>(await settle('booked'))).toMatchObject({ settled: 100_000, stillOpen: 0 });
      expect(await bal(a, s, '1010')).toBe(0);
      expect(await review()).toEqual([0, 0]);
      // the same refund in a later payout finds no room left
      const again = await imp(
        a,
        s,
        payout('P3', [line], {
          payoutDate: new Date('2026-12-04T00:00:00Z'),
          confirmSeparate: ['possible_duplicate'],
        })
      );
      expect(again).toMatchObject({ refundsApplied: 0, unappliedDebit: 100_000 });
    });

    it('refund booked first, then "loss": refused and nothing is booked, "booked" is the way', async () => {
      const s = 'gwp-loss-refused';
      const { a, settle } = await chargedBack(s);
      await refundInBooks(a, s, 'o1');
      const before = await balances(a, s);
      expect(await settle('loss')).toMatchObject({ ok: false, code: 'REFUND_IN_BOOKS' });
      expect(await bal(a, s, '5920')).toBe(0);
      expect(await balances(a, s)).toEqual(before);
      val(await settle('booked'));
      expect(await bal(a, s, '1010')).toBe(0);
    });

    it('"loss" first, refund booked later: the line comes back for review and can be put right', async () => {
      const s = 'gwp-loss-then-refund';
      const { a, args, settle, unsettle, review } = await chargedBack(s);
      const list = async () => val<any>(await op(a, s, 'listGatewayPayouts', {}));
      const open = async () =>
        val<any[]>(
          await op(a, s, 'gatewayPayoutLines', { payoutId: args.payoutId, onlyReview: true })
        );
      val(await settle('loss'));
      expect((await list()).lossesToReview).toBe(0);
      expect(await open()).toEqual([]);
      await refundInBooks(a, s, 'o1');
      expect((await list()).lossesToReview).toBe(1);
      expect(await review()).toEqual([0, 1]);
      expect(await open()).toMatchObject([
        { id: args.lineId, open: 0, reviewReason: 'refund_booked_after_loss' },
      ]);
      val(await unsettle());
      val(await settle('booked'));
      expect(await bal(a, s, '5920')).toBe(0);
      expect(await bal(a, s, '1010')).toBe(0);
      expect((await list()).lossesToReview).toBe(0);
      expect(await review()).toEqual([0, 0]);
      await allBalanced(a);
    });

    it.each(['loss', 'booked'])('undo of the payout takes a "%s" settlement back too', async as => {
      const s = `gwp-settle-undo-${as}`;
      const { a, settle, payoutId } = await chargedBack(s);
      if (as === 'booked') await refundInBooks(a, s, 'o1');
      const card = await bal(a, s, '1010');
      val(await settle(as));
      val(await undo(a, s, payoutId));
      expect(await balances(a, s)).toEqual({ bank: 100_000, fees: 0, card, parked: 0 });
      expect(await bal(a, s, '5920')).toBe(0);
      expect(await settle(as)).toMatchObject({ ok: false, code: 'PAYOUT_NOT_POSTED' });
      await allBalanced(a);
    });

    it('money received, a carried-over shortfall, and another store are refused', async () => {
      const s = 'gwp-settle-refused';
      const { a, args } = await chargedBack(s);
      const { payoutId } = await imp(
        a,
        s,
        payout('P4', [
          { kind: 'unknown', gross: 900 },
          { kind: 'carry_over', gross: -500 },
        ])
      );
      for (const l of val<any[]>(await op(a, s, 'gatewayPayoutLines', { payoutId })))
        expect(
          await op(a, s, 'settleGatewayPayoutLine', { ...args, payoutId, lineId: l.id, as: 'loss' })
        ).toMatchObject({ ok: false, code: 'PAYOUT_LINE_NOT_SETTLEABLE' });
      const before = await sql(a, `SELECT COUNT(*) AS n FROM journal_entries`);
      for (const name of ['settleGatewayPayoutLine', 'unsettleGatewayPayoutLine'])
        expect(
          await books(a, db => {
            try {
              return runStockOp(db, 'other-store', name, { ...args, as: 'loss' });
            } catch (err) {
              return (err as { code?: string }).code;
            }
          })
        ).toBe('PAYOUT_LINE_NOT_FOUND');
      expect(await sql(a, `SELECT COUNT(*) AS n FROM journal_entries`)).toEqual(before);
    });
  });

  it('a part refund that replaced the sale entry with a corrected one still clears to 0', async () => {
    const s = 'gwp-corrected';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 100_000);
    await refundInBooks(a, s, 'o1');
    await books(a, db =>
      postEntry(db, {
        storeId: s,
        source: 'order',
        sourceId: 'o1:correction',
        lines: [
          { accountId: `${s}-1010`, debit: 70_000, credit: 0 },
          { accountId: `${s}-4000`, debit: 0, credit: 70_000 },
        ],
      })
    );
    const r = await imp(
      a,
      s,
      payout('P1', [
        { kind: 'sale', orderRef: 'M-o1-0', gross: 100_000 },
        { kind: 'refund', orderRef: 'M-o1-0', gross: -30_000 },
      ])
    );
    expect(r).toMatchObject({ salesApplied: 100_000, refundsApplied: 30_000, reviewCount: 0 });
    expect(await balances(a, s)).toEqual({ bank: 70_000, fees: 0, card: 0, parked: 0 });
  });

  it('a refund line with only the recorded refund id finds its payment', async () => {
    const s = 'gwp-refund-id';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 20_000);
    await refundInBooks(a, s, 'o1');
    await sql(a, `UPDATE payments SET refund_id = 'R-77', status = 'refunded'`);
    const r = await imp(
      a,
      s,
      payout('P1', [{ kind: 'refund', transactionRef: 'R-77', gross: -20_000 }])
    );
    expect(r).toMatchObject({ refundsApplied: 20_000, reviewCount: 0 });
  });
});

describe('card payout: held, never half posted', () => {
  it.each([
    [
      'unreadable_line',
      [
        { kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 },
        { kind: 'unreadable', gross: null, fee: null, problem: 'bad_amount' },
      ],
      {},
    ],
    ['wrong_currency', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }], { currency: 'USD' }],
    [
      'total_mismatch',
      [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }],
      { reportedNet: 9_999 },
    ],
    [
      'future_date',
      [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }],
      { payoutDate: new Date('2999-01-01T00:00:00Z') },
    ],
  ] as Array<[string, L[], Record<string, unknown>]>)(
    '%s: every line is saved, nothing is posted, no cap is used',
    async (reason, lines, over) => {
      const s = `gwp-held-${reason}`;
      const a = await seed(s);
      await paidOrder(a, s, 'o1', 10_000);
      const r = await imp(a, s, payout('P1', lines, over));
      expect(r).toMatchObject({ outcome: 'held', holdReason: reason, entryId: null });
      expect(await entries(a)).toBe(0);
      expect(await bal(a, s, '1010')).toBe(10_000);
      expect(
        await sql(a, `SELECT applied_amount FROM gateway_payout_lines ORDER BY line_no`)
      ).toEqual(lines.map(() => ({ applied_amount: 0 })));
      expect(val<any>(await op(a, s, 'listGatewayPayouts', {})).held).toBe(1);
      // the held one used no room: a good payout still clears the sale in full
      const good = await imp(
        a,
        s,
        payout('P2', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }])
      );
      expect(good.salesApplied).toBe(10_000);
    }
  );

  it('accounting off: saved, not posted; the same file posts once accounting is on, under the same payout', async () => {
    const s = 'gwp-off';
    const a = await seed(s, { accounting: false });
    await paidOrder(a, s, 'o1', 10_000, { book: false });
    const file = payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 100 }]);
    const held = await imp(a, s, file);
    expect(held).toMatchObject({ outcome: 'held', holdReason: 'accounting_disabled' });
    await sql(a, `UPDATE store_config SET accounting_enabled = 1 WHERE store_id = ?`, s);
    await books(a, db => postOrderSaleJournal(db, { storeId: s, orderId: 'o1' }));
    expect(await imp(a, s, file)).toMatchObject({ outcome: 'posted', payoutId: held.payoutId });
    expect(await imp(a, s, file)).toMatchObject({ outcome: 'unchanged' });
    expect(await balances(a, s)).toEqual({ bank: 9_900, fees: 100, card: 0, parked: 0 });
    expect(await sql(a, `SELECT 1 FROM gateway_payout_lines`)).toHaveLength(1);
  });

  it('the same deposit typed by hand before: held until the merchant says it is another one', async () => {
    const s = 'gwp-manual';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    await books(a, db =>
      postEntry(db, {
        storeId: s,
        source: 'manual',
        sourceId: 'm1',
        memo: 'Payout — typed',
        postedAt: Date.parse('2026-12-02T10:00:00Z'),
        lines: [
          { accountId: `${s}-1030`, debit: 9_700, credit: 0 },
          { accountId: `${s}-5000`, debit: 300, credit: 0 },
          { accountId: `${s}-1010`, debit: 0, credit: 10_000 },
        ],
      })
    );
    const lines = [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 300 }];
    expect(await imp(a, s, payout('P1', lines))).toMatchObject({
      outcome: 'held',
      holdReason: 'possible_manual_entry',
    });
    expect(await bal(a, s, '1030')).toBe(9_700);
    // the other question is not the one that was asked
    expect(
      await imp(a, s, payout('P1', lines, { confirmSeparate: ['possible_duplicate'] }))
    ).toMatchObject({ outcome: 'held', holdReason: 'possible_manual_entry' });
    expect(
      await imp(a, s, payout('P1', lines, { confirmSeparate: ['possible_manual_entry'] }))
    ).toMatchObject({ outcome: 'posted' });
    expect(await bal(a, s, '1030')).toBe(19_400);
    // now both look the same: answering the first question shows the second, it does not skip it
    expect(
      await imp(a, s, payout('P2', lines, { confirmSeparate: ['possible_manual_entry'] }))
    ).toMatchObject({ outcome: 'held', holdReason: 'possible_duplicate' });
    expect(await bal(a, s, '1030')).toBe(19_400);
    expect(
      await imp(
        a,
        s,
        payout('P2', lines, { confirmSeparate: ['possible_manual_entry', 'possible_duplicate'] })
      )
    ).toMatchObject({ outcome: 'posted' });
  });

  it('one deposit under two references (first a file without them): held, the bank gets it once', async () => {
    const s = 'gwp-two-keys';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    const lines = [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 300 }];
    const first = await imp(a, s, payout('day:2026-12-01', lines));
    expect(await imp(a, s, payout('SET-9', lines))).toMatchObject({
      outcome: 'held',
      holdReason: 'possible_duplicate',
    });
    expect(await bal(a, s, '1030')).toBe(9_700);
    // one file dates by row, the next by the day of the deposit
    const on = (day: string) => ({ payoutDate: new Date(`${day}T00:00:00Z`) });
    for (const [ref, day] of [
      ['SET-11', '2026-12-03'],
      ['SET-12', '2026-11-28'],
    ])
      expect(await imp(a, s, payout(ref, lines, on(day)))).toMatchObject({
        outcome: 'held',
        holdReason: 'possible_duplicate',
      });
    expect(await bal(a, s, '1030')).toBe(9_700);
    // another amount, or far enough away, is another deposit
    const other = [{ kind: 'unknown', gross: 9_701 }];
    expect((await imp(a, s, payout('SET-10', other))).outcome).toBe('posted');
    expect((await imp(a, s, payout('SET-13', lines, on('2026-12-20')))).outcome).toBe('posted');
    // the first import undone: the same file is no duplicate any more
    await undo(a, s, first.payoutId);
    expect((await imp(a, s, payout('SET-9', lines))).outcome).toBe('posted');
  });

  it('typed after the import: the twin is found for this store, this net and about this date, and only while it stands', async () => {
    const s = 'gwp-typed-after';
    const a = await seed(s);
    const r = await imp(a, s, payout('P1', [{ kind: 'unknown', gross: 10_000, fee: 300 }]));
    const twin = async (net: number, day: string) =>
      val<any>(await op(a, s, 'gatewayPayoutTwin', { net, date: new Date(`${day}T12:00:00Z`) }));
    expect(await twin(9_700, '2026-12-05')).toEqual({ payoutId: r.payoutId, payoutRef: 'P1' });
    expect(await twin(9_701, '2026-12-05')).toBeNull();
    expect(await twin(9_700, '2026-12-20')).toBeNull();
    const elsewhere = await books(a, db =>
      runStockOp(db, 'other-store', 'gatewayPayoutTwin', {
        net: 9_700,
        date: new Date('2026-12-05T12:00:00Z'),
      })
    );
    expect(elsewhere).toBeNull();
    await undo(a, s, r.payoutId);
    expect(await twin(9_700, '2026-12-05')).toBeNull();
  });

  it('a posting that fails is held with its code, keeps the lines, and the next import of the file posts it', async () => {
    const s = 'gwp-fail';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    await runInDurableObject(a, (_i, st) =>
      st.storage.sql.exec(
        `CREATE TRIGGER gwp_block BEFORE INSERT ON journal_entries WHEN NEW.source = 'gateway_payout' BEGIN SELECT RAISE(ABORT, 'blocked'); END`
      )
    );
    const file = payout('P1', [{ kind: 'sale', orderRef: 'M-o1-0', gross: 10_000 }]);
    expect(await imp(a, s, file)).toMatchObject({
      outcome: 'held',
      holdReason: 'post_failed',
      errorCode: 'UNKNOWN',
    });
    expect(await sql(a, `SELECT applied_amount FROM gateway_payout_lines`)).toEqual([
      { applied_amount: 0 },
    ]);
    await runInDurableObject(a, (_i, st) => st.storage.sql.exec(`DROP TRIGGER gwp_block`));
    expect(await imp(a, s, file)).toMatchObject({ outcome: 'posted', salesApplied: 10_000 });
  });

  it('every amount 0: saved as posted, with no entry', async () => {
    const s = 'gwp-zero';
    const a = await seed(s);
    expect(await imp(a, s, payout('P1', [{ kind: 'sale', gross: 0 }]))).toMatchObject({
      outcome: 'posted',
      entryId: null,
    });
    expect(await entries(a)).toBe(0);
  });
});

describe('card payout: undo', () => {
  it('leaves every balance as before, frees the bank match and the reference; a second undo changes nothing', async () => {
    const s = 'gwp-undo';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    const before = await balances(a, s);
    const file = payout('P1', [
      { kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 300 },
      { kind: 'unknown', gross: 50 },
    ]);
    const r = await imp(a, s, file);
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('b1', ?, ?, 'f.csv')`,
        s,
        `${s}-1030`
      );
      st.storage.sql.exec(
        `INSERT INTO bank_transactions (id, store_id, statement_id, date, description, amount_fils, direction, row_hash, matched_journal_entry_id, match_status) VALUES ('t1', ?, 'b1', 1, 'deposit', 9750, 'credit', 'r1', ?, 'auto_matched')`,
        s,
        r.entryId
      );
    });
    expect(val<any>(await undo(a, s, r.payoutId))).toMatchObject({
      alreadyUndone: false,
      reversedEntry: true,
      bankLinesUnmatched: 1,
    });
    expect(await balances(a, s)).toEqual(before);
    expect(
      await sql(
        a,
        `SELECT matched_journal_entry_id AS m, match_status AS st FROM bank_transactions`
      )
    ).toEqual([{ m: null, st: 'unmatched' }]);
    expect(val<any>(await undo(a, s, r.payoutId))).toMatchObject({ alreadyUndone: true });
    expect(await entries(a)).toBe(2); // the entry and its mirror
    // rows kept, the open figures no longer count them
    expect(await sql(a, `SELECT 1 FROM gateway_payout_lines`)).toHaveLength(2);
    expect(val<any>(await op(a, s, 'listGatewayPayouts', {}))).toMatchObject({
      total: 1,
      unappliedCredit: 0,
    });
    // the same file again: a new payout, the cap is free again
    const again = await imp(a, s, file);
    expect(again).toMatchObject({ outcome: 'posted', salesApplied: 10_000 });
    expect(again.payoutId).not.toBe(r.payoutId);
    expect(await balances(a, s)).toEqual({ bank: 9_750, fees: 300, card: 0, parked: -50 });
    await allBalanced(a);
  });

  it('keeps every line marked cancelled with its match and the freed bank transaction, and no total or list counts it', async () => {
    const s = 'gwp-undo-keeps';
    const a = await seed(s);
    await paidOrder(a, s, 'o1', 10_000);
    const file = payout('P1', [
      { kind: 'sale', orderRef: 'M-o1-0', gross: 10_000, fee: 300 },
      { kind: 'unknown', gross: 50 },
    ]);
    const r = await imp(a, s, file);
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('b1', ?, ?, 'f.csv')`,
        s,
        `${s}-1030`
      );
      st.storage.sql.exec(
        `INSERT INTO bank_transactions (id, store_id, statement_id, date, description, amount_fils, direction, row_hash, matched_journal_entry_id, match_status) VALUES ('t1', ?, 'b1', 1, 'deposit', 9750, 'credit', 'r1', ?, 'auto_matched')`,
        s,
        r.entryId
      );
    });
    const lineRows = () =>
      sql<any>(
        a,
        `SELECT id, payment_id, order_id, applied_amount, cancelled_at, cancelled_by, cancelled_reason
           FROM gateway_payout_lines WHERE payout_id = ? ORDER BY line_no`,
        r.payoutId
      );
    const before = await lineRows();
    await undo(a, s, r.payoutId);
    const after = await lineRows();
    expect(after.map(l => [l.id, l.payment_id, l.order_id, l.applied_amount])).toEqual(
      before.map(l => [l.id, l.payment_id, l.order_id, l.applied_amount])
    );
    for (const l of after)
      expect(l).toMatchObject({ cancelled_by: 'u-admin', cancelled_reason: 'wrong file' });
    expect(after.every(l => l.cancelled_at > 0)).toBe(true);
    expect(
      await sql(
        a,
        `SELECT undone_bank_transaction_ids AS ids FROM gateway_payouts WHERE id = ?`,
        r.payoutId
      )
    ).toEqual([{ ids: '["t1"]' }]);
    const list = val<any>(await op(a, s, 'listGatewayPayouts', {}));
    expect(list).toMatchObject({ unappliedCredit: 0, unappliedDebit: 0, shortfallOpen: 0 });
    expect(list.payouts).toMatchObject([{ status: 'undone', reviewCount: 0 }]);
    expect(await reasons(a, s, r.payoutId)).toEqual([]);

    // a second undo keeps the first mark
    expect(val<any>(await undo(a, s, r.payoutId))).toMatchObject({ alreadyUndone: true });
    expect(await lineRows()).toEqual(after);

    // imported again: the sale is free to match once more, beside the cancelled rows
    const again = await imp(a, s, file);
    expect(again).toMatchObject({ outcome: 'posted', salesApplied: 10_000 });
    expect(again.payoutId).not.toBe(r.payoutId);
    expect(await lineRows()).toEqual(after);
  });

  it('a held payout read again keeps every line row, and marks the one that left the file', async () => {
    const s = 'gwp-reread';
    const a = await seed(s, { accounting: false });
    const lines: L[] = [
      { kind: 'sale', orderRef: 'M-a', gross: 100, fee: 3 },
      { kind: 'sale', orderRef: 'M-b', gross: 200, fee: 6 },
      { kind: 'sale', orderRef: 'M-c', gross: 300, fee: 9 },
    ];
    const rows = () =>
      sql<any>(
        a,
        `SELECT id, line_no, order_ref, cancelled_at IS NOT NULL AS cancelled, cancelled_reason
           FROM gateway_payout_lines ORDER BY order_ref`
      );
    const r = await imp(a, s, payout('P1', lines, { contentHash: 'same' }));
    expect(r).toMatchObject({ outcome: 'held' });
    const before = await rows();
    const shorter = payout('P1', [lines[0], lines[2]], { contentHash: 'same' });
    expect(await imp(a, s, shorter)).toMatchObject({ outcome: 'held', payoutId: r.payoutId });
    const after = await rows();
    expect(after.map(l => [l.id, l.order_ref, l.line_no, l.cancelled])).toEqual([
      [before[0].id, 'M-a', 1, 0],
      [before[1].id, 'M-b', 2, 1],
      [before[2].id, 'M-c', 2, 0],
    ]);
    expect(after[1].cancelled_reason).toBe('not in the file read again');
    expect(await reasons(a, s, r.payoutId)).toHaveLength(2);
  });

  it('a held payout read again with a line less and posted: the line is kept cancelled and no total counts it', async () => {
    const s = 'gwp-reread-post';
    const a = await seed(s, { accounting: false });
    const lines: L[] = [
      { kind: 'sale', orderRef: 'M-a', gross: 100, fee: 3 },
      { kind: 'sale', orderRef: 'M-b', gross: 200, fee: 6 },
      { kind: 'unknown', gross: 50 },
    ];
    const r = await imp(a, s, payout('P1', lines, { contentHash: 'same' }));
    expect(r).toMatchObject({ outcome: 'held' });
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec('UPDATE store_config SET accounting_enabled = 1 WHERE store_id = ?', s);
    });
    const again = await imp(a, s, payout('P1', lines.slice(0, 2), { contentHash: 'same' }));
    expect(again).toMatchObject({ outcome: 'posted', payoutId: r.payoutId, reviewCount: 2 });
    expect(
      await sql(a, 'SELECT line_no FROM gateway_payout_lines WHERE cancelled_at IS NOT NULL')
    ).toEqual([{ line_no: 3 }]);
    const list = val<any>(await op(a, s, 'listGatewayPayouts', {}));
    // both sales are unknown to the books, so all 300 waits on 2170, as the entry says
    expect(list).toMatchObject({ unappliedCredit: 300, unappliedDebit: 0 });
    expect(-(await bal(a, s, '2170'))).toBe(300);
    expect(list.payouts).toMatchObject([{ status: 'posted', lineCount: 2, reviewCount: 2 }]);
  });

  it('a held payout can be undone; a corrected file then takes its reference', async () => {
    const s = 'gwp-undo-held';
    const a = await seed(s);
    const bad = await imp(
      a,
      s,
      payout('P1', [{ kind: 'unknown', gross: 100 }], { reportedNet: 1 })
    );
    expect(bad.outcome).toBe('held');
    const corrected = payout('P1', [{ kind: 'unknown', gross: 200 }]);
    expect((await imp(a, s, corrected)).outcome).toBe('conflict');
    expect(val<any>(await undo(a, s, bad.payoutId))).toMatchObject({ reversedEntry: false });
    expect((await imp(a, s, corrected)).outcome).toBe('posted');
  });
});

describe('card payout: one store only', () => {
  it("another store's payment with the same reference is never matched, and its payout can be neither read nor undone", async () => {
    // both stores' rows in ONE database: only the store id in each query keeps them apart
    const [mine, other] = ['gwp-mine', 'gwp-other'];
    const a = await seed(mine);
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(
        `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
        other
      );
      for (const code of CODES)
        st.storage.sql.exec(
          `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, 'asset', 1)`,
          `${other}-${code}`,
          other,
          code,
          code
        );
    });
    await paidOrder(a, other, 'x1', 10_000, { refs: ['SHARED'] });
    const file = payout('P1', [{ kind: 'sale', orderRef: 'SHARED', gross: 10_000 }]);
    const r = await imp(a, mine, file);
    expect(r).toMatchObject({ salesApplied: 0, unappliedCredit: 10_000 });
    expect(await reasons(a, mine, r.payoutId)).toEqual(['payment_not_found']);
    expect(await bal(a, other, '1010')).toBe(10_000);
    expect(await bal(a, other, '1030')).toBe(0);

    // the same rows seen as the other store: called below the RPC door, which refuses a foreign store id by itself
    const asOther = (name: string, args: object) =>
      books(a, db => {
        try {
          return runStockOp(db, other, name as never, args as never) as any;
        } catch (err) {
          return (err as { code?: string }).code;
        }
      });
    expect(await asOther('undoGatewayPayout', { payoutId: r.payoutId, reason: 'not mine' })).toBe(
      'PAYOUT_NOT_FOUND'
    );
    expect(await asOther('gatewayPayoutLines', { payoutId: r.payoutId })).toBe('PAYOUT_NOT_FOUND');
    expect(await asOther('listGatewayPayouts', {})).toMatchObject({ total: 0, unappliedCredit: 0 });
    expect(await sql(a, `SELECT status FROM gateway_payouts`)).toEqual([{ status: 'posted' }]);
    // the same reference is free for the other store
    expect(await asOther('importGatewayPayout', file)).toMatchObject({
      outcome: 'posted',
      salesApplied: 10_000,
    });
    expect(await bal(a, mine, '1030')).toBe(10_000);
  });
});
