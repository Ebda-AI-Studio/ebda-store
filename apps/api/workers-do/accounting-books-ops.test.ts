import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc, postJournalEntry } from '@ebda-src/repo';
import { reverseEntry } from '../../../packages/repo/src/do/ledger';
import {
  journalExpenseOp,
  journalStockAdjustmentOp,
} from '../../../packages/repo/src/do/books-journals';
import { expenseDraftOp, expenseTransitionOp } from '../../../packages/repo/src/do/job-ops-b';
import { bankLedgerSideOp } from '../../../packages/repo/src/do/finance-ops';
import {
  createStockAdjustment,
  postStockAdjustment,
} from '../../../packages/repo/src/do/stock-books';
import { COA_TEMPLATE } from '../src/services/accounting/coa-template';
import type { StoreDO } from '../src/cf/store-do/store-do';

// RETIRE-PG (row 1083, group ACCOUNTING-2), the books operations on the PRODUCTION runtime (StoreDO SQLite on workerd).
// Ports, case by case:
//   accounting/accounting-stock-adjustment.test.ts   (5) -> "stock adjustment posting per type"
//   accounting/accounting-expense-lifecycle.test.ts  (3) -> "expense lifecycle"
//   accounting/bank-reconcile-difference.test.ts     (2) -> "bank ledger side"
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
const run = <T>(stub: Stub, fn: (db: ReturnType<typeof doSyncSql>) => T) =>
  runInDurableObject(stub, (_i, state) => fn(doSyncSql(state.storage)));
const S = (n: number) => `5f000000-0000-4000-8000-0000000007${String(n).padStart(2, '0')}`;

async function seeded(store: string) {
  const stub = stubFor(store);
  await stub.stockOp(
    store,
    'seedCoa',
    encodeRpc({
      accounts: COA_TEMPLATE.map(r => ({
        code: r.code,
        nameEn: r.nameEn,
        nameAr: r.nameAr ?? null,
        type: r.type,
      })),
    })
  );
  await run(stub, db =>
    db.run(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, [
      store,
    ])
  );
  return stub;
}
const account = (stub: Stub, code: string) =>
  run(stub, db => db.all('SELECT id FROM accounts WHERE code = ?', [code])[0].id as string);
const errorCode = (fn: () => unknown) => {
  try {
    fn();
    return 'no error';
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
};

describe('stock adjustment posting per type (accounting-stock-adjustment)', () => {
  // each case: 10 units at a cost of 2000 piastres = a 20000 impact, posted to the counterpart account of its type
  const cases: Array<[string, 1 | -1, string, string]> = [
    ['damage', -1, '5900', 'DR 5900 (Damage/Loss) / CR 1200 (Inventory)'],
    ['theft', -1, '5910', 'DR 5910 (Theft) / CR 1200'],
    ['write_off', -1, '5920', 'DR 5920 (Write-off) / CR 1200'],
    ['found', 1, '3000', 'DR 1200 (Inventory) / CR 3000 (Owner equity)'],
    ['return_to_supplier', -1, '2000', 'DR 2000 (AP) / CR 1200'],
  ];
  it.each(cases)('%s: %s -> counterpart %s (%s)', async (type, sign, counterpartCode, _label) => {
    const store = S(10 + cases.findIndex(c => c[0] === type));
    const stub = await seeded(store);
    await run(stub, db =>
      db.run(
        `INSERT INTO products (id, store_id, name, slug, price, cost_price, inventory, status) VALUES ('p1', ?, 'Adj Test Product', 'adj', 5000, 2000, 100, 'active')`,
        [store]
      )
    );
    const adj = await run(stub, db =>
      createStockAdjustment(db, store, {
        type,
        reason: `Test ${type}`,
        items: [{ productId: 'p1', newQty: 100 + sign * 10 }],
      })
    );
    expect(adj.status).toBe('draft');
    const impact = await run(stub, db =>
      Number(
        db.all('SELECT total_value_impact v FROM stock_adjustments WHERE id = ?', [adj.id])[0].v
      )
    );
    expect(impact).toBe(sign * 10 * 2000);

    await run(stub, db => postStockAdjustment(db, store, { id: adj.id }));
    const posted = await run(stub, db =>
      journalStockAdjustmentOp(db, store, { adjustmentId: adj.id })
    );
    expect(posted).toMatchObject({ posted: true });

    const lines = await run(stub, db =>
      db.all(
        `SELECT a.code code, l.debit debit, l.credit credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           JOIN accounts a ON a.id = l.account_id WHERE e.source = 'stock_adjustment' AND e.source_id = ?`,
        [adj.id]
      )
    );
    const dr = lines.reduce((s, l) => s + Number(l.debit), 0);
    const cr = lines.reduce((s, l) => s + Number(l.credit), 0);
    expect(dr).toBe(cr);
    expect(dr).toBe(20000); // |10 x 2000|
    expect(lines.find(l => l.code === counterpartCode)).toBeDefined();
    expect(lines.find(l => l.code === '1200')).toBeDefined();
    // the sign decides the side: a loss debits the counterpart, a gain debits the inventory
    const inv = lines.find(l => l.code === '1200')!;
    expect(sign === 1 ? Number(inv.debit) : Number(inv.credit)).toBe(20000);

    // idempotent: booking the same adjustment again posts nothing new
    const again = await run(stub, db =>
      journalStockAdjustmentOp(db, store, { adjustmentId: adj.id })
    );
    expect(again.posted).toBe(false);
  });
});

describe('expense lifecycle: draft -> approve -> post -> journal (accounting-expense-lifecycle)', () => {
  async function draft(stub: Stub, store: string, amount: number) {
    const [expenseAccountId, paidFromAccountId] = [
      await account(stub, '5200'), // Marketing
      await account(stub, '1000'), // Cash Online
    ];
    return run(stub, db =>
      expenseDraftOp(db, store, {
        expenseAccountId,
        paidFromAccountId,
        amount,
        taxAmount: 0,
        total: amount,
        originalAmount: amount,
        currency: 'EGP',
        fxRate: 1,
        expenseDate: Date.now(),
        notes: 'Test FB ad spend',
      })
    );
  }
  const step = (stub: Stub, store: string, expenseId: string, action: string) =>
    run(stub, db => expenseTransitionOp(db, store, { expenseId, action }));

  it('happy path: a draft is numbered, approved, posted, and booked DR Marketing / CR Cash', async () => {
    const store = S(20);
    const stub = await seeded(store);
    const exp = await draft(stub, store, 50000);
    expect(exp.expenseNumber).toMatch(/^EXP-\d{4}-\d{6}$/);
    expect(await step(stub, store, exp.expenseId, 'approve')).toMatchObject({
      changed: true,
      status: 'approved',
    });
    expect(await step(stub, store, exp.expenseId, 'post')).toMatchObject({
      changed: true,
      status: 'posted',
    });
    expect(
      await run(stub, db => journalExpenseOp(db, store, { expenseId: exp.expenseId }))
    ).toMatchObject({
      posted: true,
    });
    const lines = await run(stub, db =>
      db.all(
        `SELECT a.code code, l.debit debit, l.credit credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           JOIN accounts a ON a.id = l.account_id WHERE e.source = 'expense' AND e.source_id = ?`,
        [exp.expenseId]
      )
    );
    expect(lines.reduce((s, l) => s + Number(l.debit), 0)).toBe(50000);
    expect(lines.reduce((s, l) => s + Number(l.credit), 0)).toBe(50000);
    expect(lines.find(l => Number(l.debit) === 50000)?.code).toBe('5200');
    expect(lines.find(l => Number(l.credit) === 50000)?.code).toBe('1000');
  });

  it('reject path: a rejected expense can be neither approved nor posted', async () => {
    const store = S(21);
    const stub = await seeded(store);
    const exp = await draft(stub, store, 25000);
    expect(await step(stub, store, exp.expenseId, 'reject')).toMatchObject({
      changed: true,
      status: 'rejected',
    });
    expect(await step(stub, store, exp.expenseId, 'approve')).toMatchObject({
      changed: false,
      status: 'rejected',
    });
    expect(await step(stub, store, exp.expenseId, 'post')).toMatchObject({
      changed: false,
      status: 'rejected',
    });
    expect(
      await run(stub, db => journalExpenseOp(db, store, { expenseId: exp.expenseId }))
    ).toMatchObject({
      posted: false,
    });
  });

  it('a draft that was never approved cannot be posted and books nothing', async () => {
    const store = S(22);
    const stub = await seeded(store);
    const exp = await draft(stub, store, 10000);
    expect(await step(stub, store, exp.expenseId, 'post')).toMatchObject({
      changed: false,
      status: 'draft',
    });
    expect(
      await run(stub, db => journalExpenseOp(db, store, { expenseId: exp.expenseId }))
    ).toMatchObject({
      posted: false,
      skipped: 'not_posted',
    });
    expect(
      await run(stub, db =>
        Number(db.all("SELECT COUNT(*) n FROM journal_entries WHERE source = 'expense'", [])[0].n)
      )
    ).toBe(0);
  });

  it('a paid-from account that is not cash or bank is refused', async () => {
    const store = S(23);
    const stub = await seeded(store);
    const [expenseAccountId, paidFromAccountId] = [
      await account(stub, '5200'),
      await account(stub, '4000'),
    ];
    expect(
      await run(stub, db =>
        errorCode(() =>
          expenseDraftOp(db, store, {
            expenseAccountId,
            paidFromAccountId,
            amount: 1,
            taxAmount: 0,
            total: 1,
            originalAmount: 1,
            currency: 'EGP',
            fxRate: 1,
            expenseDate: Date.now(),
          })
        )
      )
    ).toBe('INVALID_PAID_FROM');
  });
});

describe('bank ledger side (bank-reconcile-difference)', () => {
  // a kept sale of 10000 and a refunded sale of 3000 (booked, then reversed): the pair nets to nothing in the balance
  async function ledger(store: string) {
    const stub = await seeded(store);
    const [cash, revenue] = [await account(stub, '1000'), await account(stub, '4000')];
    const at = Date.parse('2026-03-05T10:00:00.000Z');
    const sale = (sourceId: string, amount: number) =>
      run(stub, db =>
        postJournalEntry(db, {
          storeId: store,
          source: 'order',
          sourceId,
          postedAt: at,
          lines: [
            { accountId: cash, debit: amount, credit: 0 },
            { accountId: revenue, debit: 0, credit: amount },
          ],
        } as never)
      );
    await sale('kept', 10000);
    const refunded = await sale('refunded', 3000);
    await run(stub, db =>
      reverseEntry(db, { storeId: store, entryId: refunded.entry.id, reason: 'refund applied' })
    );
    return { stub, cash };
  }
  const side = (stub: Stub, store: string, accountId: string, startMs: number | null) =>
    run(stub, db =>
      bankLedgerSideOp(db, store, { accountId, statementId: 'stmt-1', asOfMs: Date.now(), startMs })
    );

  it('a statement with NO period start resolves: the kept sale is the balance and the unmatched amount', async () => {
    const store = S(30);
    const { stub, cash } = await ledger(store);
    const r = await side(stub, store, cash, null);
    // 10000 kept sale; the refunded sale's DR 3000 and its mirror's CR 3000 net to 0
    expect(r.debit - r.credit).toBe(10000);
    expect(r.unmatchedNet).toBe(10000);
  });

  it('a statement WITH a period start still filters by it', async () => {
    const store = S(31);
    const { stub, cash } = await ledger(store);
    const r = await side(stub, store, cash, Date.parse('2099-01-01T00:00:00.000Z'));
    expect(r.debit - r.credit).toBe(10000);
    // every entry predates the period start, so none is "unmatched in the period"
    expect(r.unmatchedCount).toBe(0);
    expect(r.unmatchedNet).toBe(0);
  });
});
