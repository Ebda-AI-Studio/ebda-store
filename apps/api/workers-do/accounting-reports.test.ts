import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { doSyncSql, encodeRpc, postJournalEntry } from '@ebda-src/repo';
import { reverseEntry } from '../../../packages/repo/src/do/ledger';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { COA_TEMPLATE } from '../src/services/accounting/coa-template';
import {
  balanceSheet,
  profitAndLoss,
  trialBalance,
} from '../src/services/accounting/reports.service';
import { AnalyticsService } from '../src/services/analytics.service';
import type { StoreDO } from '../src/cf/store-do/store-do';

// RETIRE-PG (row 1083, group ACCOUNTING-4): the GL reports on the PRODUCTION runtime (StoreDO ledger + D1 directory; a Prisma call is
// POSTGRES_REMOVED). Ports, case by case:
//   accounting/financial-reports.test.ts (12) -> "profitAndLoss", "trialBalance", "balanceSheet", "cashflowTrend"
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
const inStore = <T>(id: string, fn: () => Promise<T>) =>
  runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () => runInStoreScope(id, fn)
  );
const run = <T>(stub: Stub, fn: (db: ReturnType<typeof doSyncSql>) => T) =>
  runInDurableObject(stub, (_i, state) => fn(doSyncSql(state.storage)));

const coaRows = () =>
  COA_TEMPLATE.map(r => ({
    code: r.code,
    nameEn: r.nameEn,
    nameAr: r.nameAr ?? null,
    type: r.type,
  }));

async function liveStore(id: string): Promise<Stub> {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-rep', 'do', 'enterprise')"
  )
    .bind(id)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, writes nothing)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-rep')`,
      id,
      id
    );
  });
  await stub.stockOp(id, 'seedCoa', encodeRpc({ accounts: coaRows() }));
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      id
    );
  });
  return stub;
}

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  for (const f of ['billing', 'access', 'platform'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  setCfBindings(e as unknown as CfBindings);
});

const S = (n: number) => `5f000000-0000-4000-8000-0000000010${String(n).padStart(2, '0')}`;
const at = (iso: string) => new Date(iso);
const ms = (iso: string) => new Date(iso).getTime();

/**
 * The fixture of financial-reports.test.ts: Jan 1 opening inventory 5000 (equity), Jan 15 sale 10000, Feb 10 sale 5000, Feb 12 COGS 2000,
 * a Feb 20 sale of 3000 refunded in March (the original ends 'reversed', its mirror posts Mar 10), Mar 5 sale 7000.
 */
async function reportsStore(store: string) {
  const stub = await liveStore(store);
  const acct: Record<string, string> = {};
  for (const code of ['1000', '1200', '3000', '4000', '5000'])
    acct[code] = await run(
      stub,
      db => db.all('SELECT id FROM accounts WHERE code = ?', [code])[0].id as string
    );
  const post = (
    source: string,
    sourceId: string,
    postedAt: string,
    lines: Array<[string, number, number]>
  ) =>
    run(stub, db =>
      postJournalEntry(db, {
        storeId: store,
        source,
        sourceId,
        postedAt: ms(postedAt),
        lines: lines.map(([code, debit, credit]) => ({ accountId: acct[code], debit, credit })),
      } as never)
    );
  const sale = (sourceId: string, postedAt: string, amount: number) =>
    post('order', sourceId, postedAt, [
      ['1000', amount, 0],
      ['4000', 0, amount],
    ]);
  await post('opening_balance', 'opening', '2026-01-01T08:00:00.000Z', [
    ['1200', 5000, 0],
    ['3000', 0, 5000],
  ]);
  await sale('jan', '2026-01-15T10:00:00.000Z', 10000);
  await sale('feb', '2026-02-10T10:00:00.000Z', 5000);
  await post('order', 'feb:cogs', '2026-02-12T10:00:00.000Z', [
    ['5000', 2000, 0],
    ['1200', 0, 2000],
  ]);
  const refunded = await sale('feb-refunded', '2026-02-20T10:00:00.000Z', 3000);
  const reversal = await run(stub, db =>
    reverseEntry(db, { storeId: store, entryId: refunded.entry.id, reason: 'refund applied' })
  );
  await run(stub, db =>
    db.run('UPDATE journal_entries SET posted_at = ? WHERE id = ?', [
      ms('2026-03-10T10:00:00.000Z'),
      reversal.reversalId,
    ])
  );
  await sale('mar', '2026-03-05T10:00:00.000Z', 7000);
}

type Tb = Awaited<ReturnType<typeof trialBalance>>;
const row = (rows: Tb, code: string) => rows.find(r => r.code === code)!;

describe('profitAndLoss counts only the requested period', () => {
  const store = S(1);
  beforeAll(() => reportsStore(store));
  const pnl = (from: string, to: string) =>
    inStore(store, () => profitAndLoss(store, at(from), at(to)));

  it('January: only the January sale', async () => {
    const r = await pnl('2026-01-01T00:00:00.000Z', '2026-01-31T23:59:59.999Z');
    expect(r.totalRevenue).toBe(10000);
    expect(r.totalExpenses).toBe(0);
    expect(r.netIncome).toBe(10000);
  });

  it('February: both February sales (the later-refunded one included) and February COGS', async () => {
    // 5000 + 3000: the refunded sale's ORIGINAL (status 'reversed') still belongs to February; its reversal lands in March.
    const r = await pnl('2026-02-01T00:00:00.000Z', '2026-02-28T23:59:59.999Z');
    expect(r.totalRevenue).toBe(8000);
    expect(r.totalExpenses).toBe(2000);
    expect(r.netIncome).toBe(6000);
  });

  it('March: the March sale minus the March refund reversal', async () => {
    const r = await pnl('2026-03-01T00:00:00.000Z', '2026-03-31T23:59:59.999Z');
    expect(r.totalRevenue).toBe(4000);
    expect(r.netIncome).toBe(4000);
  });

  it('a period with no entries is 0, not the all-time total', async () => {
    const r = await pnl('2025-06-01T00:00:00.000Z', '2025-06-30T23:59:59.999Z');
    expect(r.totalRevenue).toBe(0);
    expect(r.totalExpenses).toBe(0);
  });

  it('the period boundaries are inclusive on both ends', async () => {
    const r = await pnl('2026-01-15T10:00:00.000Z', '2026-01-15T10:00:00.000Z');
    expect(r.totalRevenue).toBe(10000);
  });
});

describe('trialBalance / opening balance exclude later entries', () => {
  const store = S(2);
  beforeAll(() => reportsStore(store));

  it('as of Jan 31 contains only entries posted by then', async () => {
    const tb = await inStore(store, () => trialBalance(store, at('2026-01-31T23:59:59.999Z')));
    expect(row(tb, '4000').creditTotal).toBe(10000);
    expect(row(tb, '1000').debitTotal).toBe(10000);
    expect(row(tb, '5000').debitTotal).toBe(0);
  });

  it('before the first entry every account is zero', async () => {
    const tb = await inStore(store, () => trialBalance(store, at('2025-12-31T23:59:59.999Z')));
    expect(tb.length).toBeGreaterThan(0);
    for (const r of tb) {
      expect(r.debitTotal).toBe(0);
      expect(r.creditTotal).toBe(0);
    }
  });

  it('all-time totals net a refund to zero (original + reversal both counted)', async () => {
    const tb = await inStore(store, () => trialBalance(store));
    // 10000 + 5000 + 3000 + 7000 credited, 3000 debited by the reversal.
    expect(row(tb, '4000').creditTotal).toBe(25000);
    expect(row(tb, '4000').debitTotal).toBe(3000);
    expect(row(tb, '4000').balance).toBe(-22000);
  });
});

describe('balanceSheet balances and honours asOf', () => {
  const store = S(3);
  beforeAll(() => reportsStore(store));
  const sheet = (asOf: string) => inStore(store, () => balanceSheet(store, at(asOf)));

  it('as of Feb 28: Assets = Liabilities + Equity, earnings to date included', async () => {
    const bs = await sheet('2026-02-28T23:59:59.999Z');
    // Cash 18000 + Inventory (5000 - 2000) = 21000.
    expect(bs.totalAssets).toBe(21000);
    // Earnings to Feb 28: 10000 + 8000 - 2000.
    expect(bs.currentEarnings).toBe(16000);
    const earningsRow = bs.equity.find(r => r.kind === 'current_earnings');
    expect(earningsRow).toBeDefined();
    expect(-earningsRow!.balance).toBe(16000);
    expect(bs.totalEquity).toBe(21000);
    expect(bs.totalAssets).toBe(bs.totalLiabilities + bs.totalEquity);
    expect(bs.difference).toBe(0);
  });

  it('a later asOf reflects later entries and still balances', async () => {
    const bs = await sheet('2026-12-31T23:59:59.999Z');
    // Cash 25000 - 3000 refund + inventory 3000.
    expect(bs.totalAssets).toBe(25000);
    expect(bs.currentEarnings).toBe(20000);
    expect(bs.difference).toBe(0);
  });

  it('an asOf before any entry is an empty, balanced sheet', async () => {
    const bs = await sheet('2025-12-31T23:59:59.999Z');
    expect(bs.totalAssets).toBe(0);
    expect(bs.currentEarnings).toBe(0);
    expect(bs.difference).toBe(0);
  });
});

describe('cashflowTrend counts a refund once', () => {
  const store = S(4);
  beforeAll(() => reportsStore(store));

  it('keeps the reversed ORIGINAL sale so its reversal nets it, not doubles it', async () => {
    const trend = await inStore(store, () =>
      AnalyticsService.cashflowTrend(
        store,
        at('2026-02-01T00:00:00.000Z'),
        at('2026-03-31T23:59:59.999Z')
      )
    );
    const byDay = new Map(trend.map(p => [new Date(p.day).toISOString().slice(0, 10), p.net]));
    expect(byDay.get('2026-02-20')).toBe(3000);
    expect(byDay.get('2026-03-10')).toBe(-3000);
    // 5000 + 3000 + 7000 - 3000. Counting only 'posted' gave 9000.
    expect(trend.reduce((s, p) => s + p.net, 0)).toBe(12000);
  });
});
