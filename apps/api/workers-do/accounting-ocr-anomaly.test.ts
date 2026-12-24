import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { doSyncSql, encodeRpc, postJournalEntry } from '@ebda-src/repo';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { COA_TEMPLATE } from '../src/services/accounting/coa-template';
import { processExpenseReceipt } from '../src/services/accounting/expense-ocr.service';
import { runProfitAnomalyScan } from '../src/services/accounting/profit-anomaly.service';
import type { StoreDO } from '../src/cf/store-do/store-do';

// The model, the alert channel and the private receipt bucket are the three outside doors; everything else is the real service on the real StoreDO.
vi.mock('../src/services/accounting/gemini-ai.service', () => ({
  callGemini: vi.fn(async (a: { feature?: string }) =>
    a.feature === 'expense-ocr'
      ? {
          vendor: 'Test Vendor',
          vendorAr: null,
          invoiceDate: new Date().toISOString(),
          currency: 'EGP',
          subtotal: 50,
          taxAmount: 0,
          total: 50,
          lineItems: [{ description: 'Test', quantity: 1, unitPrice: 50, lineTotal: 50 }],
          category: 'marketing',
          confidence: 0.92,
        }
      : { explanationEn: 'X', explanationAr: 'Y', likelyCause: 'demand' }
  ),
  callGeminiBatch: vi.fn(async () => []),
}));
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/services/alerts.service')>()),
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../src/services/storage.service', async importOriginal => {
  const mod = await importOriginal<typeof import('../src/services/storage.service')>();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  return {
    ...mod,
    StorageService: Object.assign(mod.StorageService, {
      getPrivate: async () => ({ body: png, contentType: 'image/png' }),
    }),
  };
});

// RETIRE-PG (row 1083, group ACCOUNTING-2): the receipt reader and the profit-anomaly scan on the PRODUCTION runtime (StoreDO + D1 directory). Ports:
//   accounting/expense-ocr.test.ts                   (2) -> "expense ocr"  (the receipt comes from the private bucket reference the service reads
//                                                           in production; the Postgres file mocked node `https`, which workerd has no use for)
//   accounting/profit-anomaly.test.ts                (2) -> "profit anomaly scan"
//   accounting/profit-anomaly-revenue-floor.test.ts  (3) -> "revenue_drop"
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
const inStore = <T>(id: string, fn: () => Promise<T>) =>
  runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () => runInStoreScope(id, fn)
  );
const sql = <T = Record<string, unknown>>(store: string, text: string, ...p: unknown[]) =>
  runInDurableObject(
    stubFor(store),
    (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]
  );

const coaRows = () =>
  COA_TEMPLATE.map(r => ({
    code: r.code,
    nameEn: r.nameEn,
    nameAr: r.nameAr ?? null,
    type: r.type,
  }));

/** A store on its own DO (registered in the D1 directory) with the full chart seeded the way production does it. */
async function liveStore(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-oa', 'do', 'enterprise')"
  )
    .bind(id)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, writes nothing)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-oa')`,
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

const S = (n: number) => `5f000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`;

describe('expense ocr (expense-ocr)', () => {
  const ref = (store: string) => `private:stores/${store}/receipts/fake.jpg`;

  it('creates a draft expense with the receipt reference attached', async () => {
    const store = S(1);
    await liveStore(store);
    const { expenseId } = await inStore(store, () =>
      processExpenseReceipt({ storeId: store, receiptUrl: ref(store), uploadedBy: 'owner-oa' })
    );
    expect(expenseId).toBeTruthy();
    const [row] = await sql<{ status: string; receipt_image_url: string }>(
      store,
      'SELECT status, receipt_image_url FROM expenses WHERE id = ?',
      expenseId
    );
    expect(row.status).toBe('draft');
    expect(row.receipt_image_url).toBe(ref(store));
  });

  it('attaches the OCR metadata, the category account and the amount in piastres when the model succeeds', async () => {
    const store = S(2);
    await liveStore(store);
    const { expenseId } = await inStore(store, () =>
      processExpenseReceipt({ storeId: store, receiptUrl: ref(store), uploadedBy: 'owner-oa' })
    );
    const [row] = await sql<{
      ocr_json: string | null;
      category_ai_confidence: number;
      amount: number;
      expense_account_id: string;
    }>(
      store,
      'SELECT ocr_json, category_ai_confidence, amount, expense_account_id FROM expenses WHERE id = ?',
      expenseId
    );
    expect(row.ocr_json).not.toBeNull();
    expect(row.category_ai_confidence).toBeCloseTo(0.92, 2);
    expect(row.amount).toBe(5_000); // 50 EGP
    // the model said "marketing": the draft is booked against 5200 (Marketing)
    const [acct] = await sql<{ code: string }>(
      store,
      'SELECT code FROM accounts WHERE id = ?',
      row.expense_account_id
    );
    expect(acct.code).toBe('5200');
  });

  it('refuses a receipt reference that points outside the store (never reads another store file)', async () => {
    const store = S(3);
    await liveStore(store);
    const { expenseId } = await inStore(store, () =>
      processExpenseReceipt({
        storeId: store,
        receiptUrl: `private:stores/${S(4)}/receipts/other.jpg`,
        uploadedBy: 'owner-oa',
      })
    );
    const [row] = await sql<{ amount: number; ocr_json: string | null }>(
      store,
      'SELECT amount, ocr_json FROM expenses WHERE id = ?',
      expenseId
    );
    expect(row.amount).toBe(0); // a failed-read draft for the merchant to fill in, nothing parsed
    expect(row.ocr_json).toBeNull();
  });
});

describe('profit anomaly scan (profit-anomaly)', () => {
  it('returns the documented shape on a store with no GL activity', async () => {
    const store = S(10);
    await liveStore(store);
    const result = await inStore(store, () => runProfitAnomalyScan(store));
    expect(typeof result.detected).toBe('number');
    expect(typeof result.p0Count).toBe('number');
    expect(result.detected).toBe(0); // zero against zero is no anomaly
    expect(result.p0Count).toBe(0);
  });

  it('does not crash when there are no journal entries', async () => {
    const store = S(11);
    await liveStore(store);
    await expect(inStore(store, () => runProfitAnomalyScan(store))).resolves.toMatchObject({
      p0Count: 0,
    });
  });
});

describe('revenue_drop (profit-anomaly-revenue-floor)', () => {
  const DAY = 24 * 60 * 60 * 1000;

  async function storeWithSales(
    store: string,
    sales: Array<{ daysAgo: number; piastres: number }>
  ) {
    const stub = await liveStore(store);
    const id = (code: string) =>
      runInDurableObject(
        stub,
        (_i, s) =>
          s.storage.sql.exec('SELECT id FROM accounts WHERE code = ?', code).toArray()[0]
            .id as string
      );
    const [cash, revenue] = [await id('1000'), await id('4000')];
    let i = 0;
    for (const sale of sales)
      await runInDurableObject(stub, (_inst, state) =>
        postJournalEntry(doSyncSql(state.storage), {
          storeId: store,
          source: 'order',
          sourceId: `sale-${store}-${i++}`,
          postedAt: Date.now() - sale.daysAgo * DAY,
          lines: [
            { accountId: cash, debit: sale.piastres, credit: 0 },
            { accountId: revenue, debit: 0, credit: sale.piastres },
          ],
        } as never)
      );
  }
  const revenueDrop = async (store: string) =>
    (
      await sql<{ severity: string; baseline_28d: number }>(
        store,
        "SELECT severity, baseline_28d FROM profit_anomalies WHERE store_id = ? AND metric = 'revenue_drop'",
        store
      )
    )[0];

  it('a thin store (30 EGP/week) with a quiet week does not page', async () => {
    const store = S(20);
    await storeWithSales(store, [
      { daysAgo: 10, piastres: 3000 },
      { daysAgo: 17, piastres: 3000 },
      { daysAgo: 24, piastres: 3000 },
    ]);
    await inStore(store, () => runProfitAnomalyScan(store));
    expect(await revenueDrop(store)).toBeUndefined();
  });

  it('a real drop off a real baseline still pages p0', async () => {
    const store = S(21);
    await storeWithSales(store, [
      { daysAgo: 10, piastres: 3_000_000 },
      { daysAgo: 17, piastres: 3_000_000 },
      { daysAgo: 24, piastres: 3_000_000 },
      { daysAgo: 2, piastres: 1_000_000 },
    ]);
    await inStore(store, () => runProfitAnomalyScan(store));
    expect(await revenueDrop(store)).toMatchObject({ severity: 'p0' });
  });

  it('the baseline is the three weeks BEFORE the current week, not a window containing it', async () => {
    const store = S(22);
    await storeWithSales(store, [
      { daysAgo: 10, piastres: 1_000_000 },
      { daysAgo: 17, piastres: 1_000_000 },
      { daysAgo: 24, piastres: 1_000_000 },
      { daysAgo: 2, piastres: 580_000 },
    ]);
    await inStore(store, () => runProfitAnomalyScan(store));
    const row = await revenueDrop(store);
    expect(row).toMatchObject({ severity: 'p0' });
    expect(Number(row.baseline_28d)).toBeCloseTo(1_000_000, 0);
  });
});
