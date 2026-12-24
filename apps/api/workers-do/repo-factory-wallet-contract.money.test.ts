// Wallet movements and their GL half through the real WalletService on a store's Durable Object (Ruling WALLET-GL-1). Ported from
// tests/integration/repo-factory-wallet-contract.test.ts, which ran every scenario on Postgres AND on the DO and asserted the two
// traces equal: with Postgres gone only the DO side runs, so each scenario now asserts the absolute figures the parity run proved.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

type Row = Record<string, any>;

// as wrangler.jsonc does for the Worker
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn(async () => true) },
}));

import '../src/lib/store-scope-resolver';
import { WalletService } from '../src/services/wallet.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});

/** One store on its DO with the chart of accounts; `accounting` is the merchant's switch. */
async function shop(accounting: boolean) {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const ts = Date.now() - 1000;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(store, ts)
    .run();
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, ?)`,
    store,
    accounting ? 1 : 0
  );
  for (const [code, type] of Object.entries({
    1000: 'asset',
    2150: 'liability',
    4100: 'revenue',
    5950: 'expense',
  }))
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
      `a${code}`,
      store,
      code,
      code,
      type
    );
  const customer = `w-${crypto.randomUUID()}`;
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES (?, ?, 'W', 'C', ?)`,
    `crm-${customer}`,
    store,
    customer
  );
  const adj = (amount: number, requestKey: string) =>
    inRequest(() =>
      WalletService.adminAdjust({
        storeId: store,
        customerId: customer,
        amount,
        note: 'n',
        actorId: 'owner',
        requestKey,
      })
    );
  const apply = (amount: number, type: 'expire' | 'refund_credit', key: string, client?: never) =>
    inRequest(() =>
      WalletService.applyEntry(
        { storeId: store, customerId: customer, amount, type, idempotencyKey: key },
        client
      )
    );
  const balance = async () =>
    (await q('SELECT balance FROM customer_wallets WHERE customer_id = ?', customer))[0]
      ?.balance as number | undefined;
  const rows = () => q('SELECT amount FROM wallet_transactions WHERE customer_id = ?', customer);
  /** per-account debit / credit totals, whether the ledger balances, and how many entries were posted */
  const ledger = async () => {
    const lines = await q(
      `SELECT a.code AS code, COALESCE(SUM(l.debit), 0) AS debit, COALESCE(SUM(l.credit), 0) AS credit
         FROM journal_lines l JOIN accounts a ON a.id = l.account_id GROUP BY a.code ORDER BY a.code`
    );
    const trial = Object.fromEntries(
      lines.map(l => [l.code, { debit: Number(l.debit), credit: Number(l.credit) }])
    );
    return {
      trial,
      balanced:
        lines.reduce((s, l) => s + Number(l.debit), 0) ===
        lines.reduce((s, l) => s + Number(l.credit), 0),
      entries: Number((await q('SELECT COUNT(*) AS n FROM journal_entries'))[0]!.n),
    };
  };
  return { store, customer, adj, apply, balance, rows, ledger };
}

describe('wallet movements and their GL half on the DO (WALLET-GL-1)', () => {
  it('goodwill credit, admin reversal and a forfeit land on 2150 / 5950 / 4100 the same way, 2150 equals the balance', async () => {
    const w = await shop(true);
    await w.adj(5_000, 'a');
    await w.adj(-1_500, 'b');
    await w.apply(-500, 'expire', 'exp-1');
    const ledger = await w.ledger();
    expect(await w.balance()).toBe(3_000);
    expect(ledger.balanced).toBe(true);
    expect(ledger.trial['2150']).toEqual({ debit: 2_000, credit: 5_000 });
    expect(ledger.trial['5950']).toEqual({ debit: 5_000, credit: 1_500 });
    expect(ledger.trial['4100']).toEqual({ debit: 0, credit: 500 });
  });

  it('a replay moves no money and posts no second entry', async () => {
    const w = await shop(true);
    await w.adj(2_000, 'r');
    const again = await w.adj(2_000, 'r');
    expect({ replayed: again.replayed, balance: again.balance }).toEqual({
      replayed: true,
      balance: 2_000,
    });
    expect((await w.ledger()).entries).toBe(1);
  });

  it('a debit below zero is refused on both, nothing is journaled', async () => {
    // the Postgres twin and the DO each refused it; the DO is all that remains
    const w = await shop(true);
    await w.adj(1_000, 'p');
    const before = await w.ledger();
    await expect(w.adj(-5_000, 'q')).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' });
    expect(await w.balance()).toBe(1_000);
    expect(await w.ledger()).toEqual(before);
  });

  it('with accounting off the wallet moves and the ledger stays empty', async () => {
    const w = await shop(false);
    expect((await w.adj(700, 'off')).balance).toBe(700);
    expect(await w.balance()).toBe(700);
    expect((await w.ledger()).entries).toBe(0);
  });

  it('Ruling WALLET-DO-TX-2: a DO wallet credit inside a Postgres transaction that fails is replayed by the retry, never doubled', async () => {
    // There is no Postgres transaction on the Worker any more; the property that remains is the one the ruling protected: a request
    // that fails AFTER the DO wallet write and is retried replays the same key instead of crediting again.
    const w = await shop(true);
    const failing = () =>
      inRequest(async () => {
        await WalletService.applyEntry({
          storeId: w.store,
          customerId: w.customer,
          amount: 4_000,
          type: 'refund_credit',
          idempotencyKey: 'return-credit:tx-1',
        });
        throw new Error('the request fails after the wallet write');
      });
    for (let attempt = 0; attempt < 3; attempt++)
      await expect(failing()).rejects.toThrow('the request fails after the wallet write');
    expect(await w.balance()).toBe(4_000); // credited once after three attempts
    expect(await w.rows()).toHaveLength(1);
    // a caller-supplied client takes the same DO path and replays the same key
    const viaClient = await w.apply(4_000, 'refund_credit', 'return-credit:tx-1', {} as never);
    expect(viaClient.replayed).toBe(true);
    expect(await w.balance()).toBe(4_000);
    // the merchant's manual adjustment (the route runs inside the request's tenant scope) applies once and replays
    expect((await w.adj(500, 'in-tx')).replayed).toBe(false);
    expect((await w.adj(500, 'in-tx')).replayed).toBe(true);
    expect(await w.balance()).toBe(4_500);
  });
});
