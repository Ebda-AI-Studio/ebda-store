import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc, postJournalEntry } from '@ebda-src/repo';
import { postOrderSaleJournal, reverseEntry } from '../../../packages/repo/src/do/ledger';
import { COA_TEMPLATE } from '../src/services/accounting/coa-template';
import type { StoreDO } from '../src/cf/store-do/store-do';

// RETIRE-PG (register row 1083, group ACCOUNTING-1): the ledger core on the PRODUCTION runtime (StoreDO SQLite on workerd). Ports, case by case:
//   tests/integration/accounting/accounting-coa-seed.test.ts      (1)  -> "chart of accounts"
//   tests/integration/accounting/journal-service.test.ts          (4)  -> "journal entries"
//   tests/integration/accounting/sequence-service.test.ts         (4)  -> "journal numbers" (3 ported; "unknown kind throws" was a TypeScript
//                                                                         guard of the Postgres service; the DO has fixed kinds, PG-NO-PORT-1222)
//   tests/integration/accounting/accounting-idempotency.test.ts   (1)  -> "the sale journal is posted once"
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
const run = <T>(stub: Stub, fn: (db: ReturnType<typeof doSyncSql>) => T) =>
  runInDurableObject(stub, (_i, state) => fn(doSyncSql(state.storage)));

const S = (n: number) => `5f000000-0000-4000-8000-0000000006${String(n).padStart(2, '0')}`;
const YEAR = new Date().getUTCFullYear();

/** A store on its own DO with the full chart seeded the way production does it (the `seedCoa` stock op). */
async function seeded(store: string) {
  const stub = stubFor(store);
  await stub.stockOp(store, 'seedCoa', encodeRpc({ accounts: coaRows() }));
  await run(stub, db =>
    db.run(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, [
      store,
    ])
  );
  return stub;
}
const coaRows = () =>
  COA_TEMPLATE.map(r => ({
    code: r.code,
    nameEn: r.nameEn,
    nameAr: r.nameAr ?? null,
    type: r.type,
  }));
const account = (stub: Stub, code: string) =>
  run(stub, db => db.all('SELECT id FROM accounts WHERE code = ?', [code])[0].id as string);

describe('chart of accounts (accounting-coa-seed)', () => {
  it('seeds every template account as a system account on a fresh store and is idempotent', async () => {
    const store = S(1);
    const stub = stubFor(store);
    await stub.stockOp(store, 'seedCoa', encodeRpc({ accounts: coaRows() }));
    const count = () => run(stub, db => Number(db.all('SELECT COUNT(*) n FROM accounts', [])[0].n));
    expect(await count()).toBe(COA_TEMPLATE.length); // never a literal: the template grows
    const codes = new Set(COA_TEMPLATE.map(r => r.code));
    for (const c of ['2170', '5810', '2180', '1300']) expect(codes.has(c), c).toBe(true);

    await stub.stockOp(store, 'seedCoa', encodeRpc({ accounts: coaRows() })); // re-run: no duplicates
    expect(await count()).toBe(COA_TEMPLATE.length);

    const cash = await run(
      stub,
      db => db.all('SELECT name_en, name_ar FROM accounts WHERE code = ?', ['1000'])[0]
    );
    expect(cash).toMatchObject({ name_en: 'Cash Online', name_ar: 'كاش مدفوعات إلكترونية' });
    expect(
      await run(stub, db =>
        Number(db.all('SELECT COUNT(*) n FROM accounts WHERE is_system = 0', [])[0].n)
      )
    ).toBe(0);
    expect(
      await run(stub, db =>
        Number(db.all("SELECT COUNT(*) n FROM accounts WHERE type = 'expense'", [])[0].n)
      )
    ).toBeGreaterThan(10);
  });
});

describe('journal entries (journal-service)', () => {
  const post = (stub: Stub, store: string, over: Record<string, unknown>) =>
    run(stub, db => postJournalEntry(db, { storeId: store, ...over } as never));

  it('posts a balanced entry with a JE-<year>-<6 digits> number', async () => {
    const store = S(2);
    const stub = await seeded(store);
    const [cash, rev] = [await account(stub, '1000'), await account(stub, '4000')];
    const r = await post(stub, store, {
      source: 'manual',
      sourceId: 'unit-test-1',
      memo: 'cash sale 1 EGP',
      lines: [
        { accountId: cash, debit: 1000, credit: 0 },
        { accountId: rev, debit: 0, credit: 1000 },
      ],
    });
    expect(r.created).toBe(true);
    expect(r.entry.status).toBe('posted');
    expect(r.entry.entryNumber).toMatch(/^JE-\d{4}-\d{6}$/);
  });

  it('refuses to post an unbalanced entry and writes nothing', async () => {
    const store = S(3);
    const stub = await seeded(store);
    const cash = await account(stub, '1000');
    const outcome = await run(stub, db => {
      try {
        postJournalEntry(db, {
          storeId: store,
          source: 'manual',
          sourceId: 'unit-test-bad',
          lines: [{ accountId: cash, debit: 500, credit: 0 }],
        } as never);
        return 'posted';
      } catch (err) {
        return (err as { code?: string; message: string }).code ?? (err as Error).message;
      }
    });
    expect(outcome).toBe('JOURNAL_UNBALANCED');
    expect(
      await run(stub, db => Number(db.all('SELECT COUNT(*) n FROM journal_entries', [])[0].n))
    ).toBe(0);
  });

  it('is idempotent on a duplicate (source, sourceId): the first entry stays, the second call posts nothing', async () => {
    const store = S(4);
    const stub = await seeded(store);
    const [cash, rev] = [await account(stub, '1000'), await account(stub, '4000')];
    const lines = (n: number) => [
      { accountId: cash, debit: n, credit: 0 },
      { accountId: rev, debit: 0, credit: n },
    ];
    const a = await post(stub, store, {
      source: 'order',
      sourceId: 'order-99',
      lines: lines(2000),
    });
    const b = await post(stub, store, {
      source: 'order',
      sourceId: 'order-99',
      lines: lines(9999),
    });
    expect(b.created).toBe(false);
    expect(b.entry.id).toBe(a.entry.id);
    const debits = await run(stub, db =>
      db
        .all('SELECT debit FROM journal_lines WHERE entry_id = ? AND debit > 0', [a.entry.id])
        .map(r => r.debit)
    );
    expect(debits).toEqual([2000]);
  });

  it('reverses an entry with a mirror entry and marks the original reversed', async () => {
    const store = S(5);
    const stub = await seeded(store);
    const [cash, rev] = [await account(stub, '1000'), await account(stub, '4000')];
    const a = await post(stub, store, {
      source: 'manual',
      sourceId: 'rev-1',
      lines: [
        { accountId: cash, debit: 3000, credit: 0 },
        { accountId: rev, debit: 0, credit: 3000 },
      ],
    });
    const r = await run(stub, db =>
      reverseEntry(db, { storeId: store, entryId: a.entry.id, reason: 'test reversal' })
    );
    expect(r.reversed).toBe(true);
    const orig = await run(
      stub,
      db =>
        db.all('SELECT status, reversed_by_id FROM journal_entries WHERE id = ?', [a.entry.id])[0]
    );
    expect(orig.status).toBe('reversed');
    expect(orig.reversed_by_id).toBe(r.reversalId);
    const mirror = await run(stub, db =>
      db.all('SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ?', [
        r.reversalId,
      ])
    );
    expect(mirror.find(l => l.credit === 3000 && l.account_id === cash)).toBeDefined();
    expect(mirror.find(l => l.debit === 3000 && l.account_id === rev)).toBeDefined();
    // reversing again is a no-op
    const again = await run(stub, db =>
      reverseEntry(db, { storeId: store, entryId: a.entry.id, reason: 'again' })
    );
    expect(again.reversed).toBe(false);
  });
});

describe('journal numbers (sequence-service)', () => {
  const lineSet = async (stub: Stub) => [
    { accountId: await account(stub, '1000'), debit: 100, credit: 0 },
    { accountId: await account(stub, '4000'), debit: 0, credit: 100 },
  ];

  it('returns 1 on the first call per store and increments', async () => {
    const store = S(6);
    const stub = await seeded(store);
    const lines = await lineSet(stub);
    const first = await run(stub, db =>
      postJournalEntry(db, { storeId: store, source: 'manual', sourceId: 'a', lines } as never)
    );
    const second = await run(stub, db =>
      postJournalEntry(db, { storeId: store, source: 'manual', sourceId: 'b', lines } as never)
    );
    expect(first.entry.entryNumber).toBe(`JE-${YEAR}-000001`);
    expect(second.entry.entryNumber).toBe(`JE-${YEAR}-000002`);
  });

  it('keeps the journal counter separate from every other kind', async () => {
    const store = S(7);
    const stub = await seeded(store);
    await run(stub, db =>
      db.run("INSERT INTO sequences (store_id, kind, next, updated_at) VALUES (?, 'po', 7, ?)", [
        store,
        Date.now(),
      ])
    );
    const lines = await lineSet(stub);
    const r = await run(stub, db =>
      postJournalEntry(db, { storeId: store, source: 'manual', sourceId: 'a', lines } as never)
    );
    expect(r.entry.entryNumber).toBe(`JE-${YEAR}-000001`);
    expect(
      await run(stub, db =>
        Number(db.all("SELECT next FROM sequences WHERE kind = 'po'", [])[0].next)
      )
    ).toBe(7);
  });

  it('survives 20 concurrent posts without a duplicate number', async () => {
    const store = S(8);
    const stub = await seeded(store);
    const lines = await lineSet(stub);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        run(stub, db =>
          postJournalEntry(db, {
            storeId: store,
            source: 'manual',
            sourceId: `c-${i}`,
            lines,
          } as never)
        )
      )
    );
    expect(new Set(results.map(r => r.entry.entryNumber)).size).toBe(20);
  });
});

describe('the sale journal is posted once (accounting-idempotency)', () => {
  it('five parallel postings of one paid order leave exactly the sale entry and the cost entry', async () => {
    const store = S(9);
    const stub = await seeded(store);
    await run(stub, db => {
      db.run(
        `INSERT INTO products (id, store_id, name, slug, price, cost_price, inventory, status) VALUES ('p1', ?, 'Idempotency Product', 'idem', 1000, 500, 10, 'active')`,
        [store]
      );
      db.run(
        `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address)
         VALUES ('o1', ?, 'IDEM-1', 'confirmed', 'paid', 1000, 0, 0, 0, 1000, 0, '{}', '{}')`,
        [store]
      );
      db.run(
        `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Idempotency Product', 1, 1000, 1000, 500)`,
        []
      );
      db.run(
        `INSERT INTO payments (id, order_id, provider, status, amount, paid_at) VALUES ('pay1', 'o1', 'paymob', 'completed', 1000, ?)`,
        [Date.now()]
      );
    });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        run(stub, db => postOrderSaleJournal(db, { storeId: store, orderId: 'o1' }))
      )
    );
    const entries = await run(stub, db =>
      db
        .all("SELECT source_id FROM journal_entries WHERE source = 'order'", [])
        .map(r => r.source_id)
    );
    expect(entries.sort()).toEqual(['o1', 'o1:cogs']);
  });
});
