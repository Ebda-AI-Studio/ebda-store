import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { requestBudget } from '../../lib/request-budget';
import { instrumentBindings, newIoTally, runWithIoTally } from '../../lib/io-tally';
import { runRequestCostRollup } from '../../lib/request-cost-rollup';

// LAZY-LOAD-COST-STANDARD-1221: D1 rows and DO calls per request are counted, travel in ONE data point, and a daily roll-up turns them
// into class budgets, a cost per 100 stores per month and alerts.

const USD_PER_MILLION = {
  workerRequests: 0.3,
  d1RowsRead: 0.001,
  d1RowsWritten: 1,
  doRequests: 0.15,
};
const NO_ALLOWANCE = {
  doDurationUsdPerMillionGbS: 12.5,
  included: {
    workerRequests: 0,
    d1RowsRead: 0,
    d1RowsWritten: 0,
    doRequests: 0,
    doGbSeconds: 400_000,
  },
  usdPerMillion: USD_PER_MILLION,
};
const REAL_ALLOWANCE = {
  ...NO_ALLOWANCE,
  included: {
    workerRequests: 10e6,
    d1RowsRead: 25e9,
    d1RowsWritten: 50e6,
    doRequests: 1e6,
    doGbSeconds: 400_000,
  },
};
const settle = () => new Promise(r => setTimeout(r, 10));
type Cfg = NonNullable<Parameters<typeof runRequestCostRollup>[5]>;
type Alerted = NonNullable<Parameters<typeof runRequestCostRollup>[3]>;

describe('D1 rows are counted from the result meta', () => {
  interface Stmt {
    bind(): Stmt;
    all(): Promise<unknown>;
    run(): Promise<unknown>;
    first(): Promise<unknown>;
  }
  const fakeD1 = () => ({
    prepare: (_sql: string): Stmt => {
      const stmt: Stmt = {
        bind: () => stmt,
        all: async () => ({ results: [], meta: { rows_read: 40, rows_written: 0 } }),
        run: async () => ({ success: true, meta: { rows_read: 3, rows_written: 2 } }),
        first: async () => ({ n: 1 }),
      };
      return stmt;
    },
    batch: async (stmts: unknown[]) =>
      stmts.map(() => ({ meta: { rows_read: 10, rows_written: 5 } })),
  });

  it('all(), run() and batch() add their rows to the request tally; first() adds the call but no rows', async () => {
    const env = instrumentBindings({ PLATFORM_DB: fakeD1() }) as {
      PLATFORM_DB: ReturnType<typeof fakeD1>;
    };
    const t = newIoTally();
    await runWithIoTally(t, async () => {
      await env.PLATFORM_DB.prepare('SELECT 1').bind().all();
      await env.PLATFORM_DB.prepare('UPDATE x').bind().run();
      await env.PLATFORM_DB.prepare('SELECT 2').bind().first();
      await env.PLATFORM_DB.batch([env.PLATFORM_DB.prepare('a'), env.PLATFORM_DB.prepare('b')]);
    });
    expect(t.n.d1).toBe(4);
    expect(t.rowsRead).toBe(40 + 3 + 20);
    expect(t.rowsWritten).toBe(0 + 2 + 10);
  });

  it('a call outside a request opens no tally and changes nothing', async () => {
    const env = instrumentBindings({ PLATFORM_DB: fakeD1() }) as {
      PLATFORM_DB: ReturnType<typeof fakeD1>;
    };
    const r = (await env.PLATFORM_DB.prepare('SELECT 1').bind().all()) as {
      meta: { rows_read: number };
    };
    expect(r.meta.rows_read).toBe(40);
  });
});

describe('the data point carries rows and DO calls, still ONE point per request', () => {
  it('doubles 8..10 are D1 rows read, rows written and other-DO calls; zeros without a tally', async () => {
    const points: Array<Record<string, unknown>> = [];
    const app = express();
    app.use(
      requestBudget(
        () => ({ writeDataPoint: p => void points.push(p) }),
        () => 0
      )
    );
    app.use((q, res, next) => {
      const io = newIoTally();
      io.n['store-do'] = 2;
      io.n['auth-state'] = 1;
      io.n['do-other'] = 4;
      io.rowsRead = 120;
      io.rowsWritten = 9;
      if (q.path === '/with') res.locals.ioTally = io;
      next();
    });
    app.get('/with', (_q, s) => void s.json({}));
    app.get('/without', (_q, s) => void s.json({}));
    await request(app).get('/with');
    await request(app).get('/without');
    await settle();
    expect(points).toHaveLength(2);
    expect((points[0]!.doubles as number[]).slice(7)).toEqual([120, 9, 4]);
    expect((points[1]!.doubles as number[]).slice(7)).toEqual([0, 0, 0]);
    expect((points[0]!.doubles as number[]).length).toBe(10);
  });
});

describe('the daily roll-up', () => {
  const row = (
    route: string,
    method: string,
    requests: number,
    rowsRead: number,
    rowsWritten: number,
    doCalls: number
  ) => ({
    route,
    method,
    requests,
    rows_read: rowsRead,
    rows_written: rowsWritten,
    do_calls: doCalls,
  });
  const run = async (
    rows: ReturnType<typeof row>[],
    opts: {
      stores?: number | null;
      cfg?: Cfg;
      state?: Alerted;
      gbSecondsPerDay?: number | null;
    } = {}
  ) => {
    const send = vi.fn(async () => 'sent' as const);
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ data: rows }), { status: 200 })
    );
    const out = await runRequestCostRollup(
      { accountId: 'a', token: 't' },
      fetchImpl as never,
      send as never,
      opts.state,
      async () => (opts.stores === undefined ? 10 : opts.stores),
      opts.cfg,
      async () => opts.gbSecondsPerDay ?? null
    );
    return { out, send, fetchImpl };
  };
  const memory = (initial: string[] = []): Alerted & { now: () => string[] } => {
    let held = initial;
    return { get: async () => held, put: async r => void (held = r), now: () => held };
  };

  it('skips without the analytics secrets, never an error', async () => {
    const r = await runRequestCostRollup({}, vi.fn() as never, vi.fn() as never);
    expect(r).toEqual({ skipped: true, alerted: 0, per100StoresUsd: null });
  });

  it('a storefront read class over its DO-call budget is alerted once per incident, named by its class', async () => {
    const state = memory();
    const rows = [row('/api/v1/public/products', 'GET', 1000, 20_000, 0, 9_000)]; // 9 DO calls per request, budget 3
    const first = await run(rows, { state });
    expect(first.out.alerted).toBe(1);
    expect(first.send).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'p1',
        title: 'Request class over its cost budget: storefront-read',
      })
    );
    const again = await run(rows, { state });
    expect(again.out.alerted).toBe(0); // same incident
    const healthy = await run([row('/api/v1/public/products', 'GET', 1000, 20_000, 0, 1_000)], {
      state,
    });
    expect(healthy.out.alerted).toBe(0);
    expect(state.now()).toEqual([]); // seen healthy: the incident is over
    const back = await run(rows, { state });
    expect(back.out.alerted).toBe(1); // a new incident pages again
  });

  it('a quiet class (under 500 requests a day) never pages, whatever its average', async () => {
    const r = await run([row('/api/v1/public/products', 'GET', 100, 99_999, 99_999, 99_999)]);
    expect(r.out.alerted).toBe(0);
  });

  it('routes are grouped by method and template: a cart write is the checkout class, an admin write the admin-write class', async () => {
    const r = await run([
      row('/api/v1/public/cart/items', 'POST', 1000, 0, 0, 50_000),
      row('/api/v1/stores/:storeId/products', 'POST', 1000, 0, 0, 50_000),
    ]);
    const titles = r.send.mock.calls.map(c => (c as unknown as [{ title: string }])[0].title);
    expect(titles).toContain('Request class over its cost budget: storefront-checkout');
    expect(titles).toContain('Request class over its cost budget: admin-write');
  });

  it('turns the day into a cost per 100 stores per month from the prices in the config', async () => {
    const cfg = {
      minRequestsPerDay: 500,
      capPer100StoresMonthUsd: null,
      prices: NO_ALLOWANCE,
      classes: [
        { id: 'other', match: '.*', budget: { d1RowsRead: 1e9, d1RowsWritten: 1e9, doCalls: 1e9 } },
      ],
    } as Cfg;
    // day = (1000*0.3 + 50000*0.001 + 100*1 + 2000*0.15) / 1e6; month = day * 30; per 100 of 10 stores = month / 10 * 100
    const r = await run([row('/x', 'GET', 1000, 50_000, 100, 2_000)], { cfg, stores: 10 });
    const day = (1000 * 0.3 + 50_000 * 0.001 + 100 * 1 + 2_000 * 0.15) / 1e6;
    expect(r.out.per100StoresUsd).toBeCloseTo(((day * 30) / 10) * 100, 10);
    const unknown = await run([row('/x', 'GET', 1000, 50_000, 100, 2_000)], { cfg, stores: null });
    expect(unknown.out.per100StoresUsd).toBeNull();
  });

  const allowanceCfg = (cap: number | null) =>
    ({
      minRequestsPerDay: 500,
      capPer100StoresMonthUsd: cap,
      prices: REAL_ALLOWANCE,
      classes: [
        { id: 'other', match: '.*', budget: { d1RowsRead: 1e9, d1RowsWritten: 1e9, doCalls: 1e9 } },
      ],
    }) as Cfg;

  it('the estimate is the marginal bill: usage inside the included allowances costs nothing', async () => {
    // 100k requests a day = 3M a month, under the 10M included: free.
    const free = await run([row('/x', 'GET', 100_000, 1_000_000, 100, 10_000)], {
      cfg: allowanceCfg(null),
      stores: 10,
    });
    expect(free.out.per100StoresUsd).toBe(0);
  });

  it('only the part over the allowance is billed, per meter, at the list price', async () => {
    // 1M requests a day = 30M a month: 20M over 10M included at $0.30 per million = $6.00; the other meters stay inside.
    const r = await run([row('/x', 'GET', 1_000_000, 1_000_000, 100, 10_000)], {
      cfg: allowanceCfg(null),
      stores: 10,
    });
    expect(r.out.per100StoresUsd).toBeCloseTo((6 / 10) * 100, 6);
  });

  it('DO duration over its allowance adds to the bill at the GB-s rate', async () => {
    // 20,000 GB-s a day = 600,000 a month: 200,000 over 400,000 included at $12.50 per million = $2.50.
    const r = await run([row('/x', 'GET', 1000, 0, 0, 0)], {
      cfg: allowanceCfg(null),
      stores: 10,
      gbSecondsPerDay: 20_000,
    });
    expect(r.out.per100StoresUsd).toBeCloseTo((2.5 / 10) * 100, 6);
  });

  it('DO duration estimate near 400,000 GB-s a month is alerted once; an unknown duration never alerts', async () => {
    const state = memory();
    const rows = [row('/x', 'GET', 1000, 0, 0, 0)];
    // 11,000 GB-s a day x 30 = 330,000 = 82% of the allowance (warns from 80%).
    const near = await run(rows, { cfg: allowanceCfg(null), state, gbSecondsPerDay: 11_000 });
    expect(near.send).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Durable Object duration is near its included monthly allowance',
      })
    );
    expect(
      (await run(rows, { cfg: allowanceCfg(null), state, gbSecondsPerDay: 11_000 })).out.alerted
    ).toBe(0);
    const low = await run(rows, { cfg: allowanceCfg(null), gbSecondsPerDay: 5_000 });
    expect(low.send).not.toHaveBeenCalled();
    const unknown = await run(rows, { cfg: allowanceCfg(null), gbSecondsPerDay: null });
    expect(unknown.send).not.toHaveBeenCalled();
  });

  it('the shipped config carries verified prices, the cap and the allowances', async () => {
    const shipped = (await import('../../lib/request-cost-budget.json')).default as {
      capPer100StoresMonthUsd: number | null;
      prices: { verified: boolean; sources: string[]; included: Record<string, number> };
    };
    expect(shipped.capPer100StoresMonthUsd).toBe(10);
    expect(shipped.prices.verified).toBe(true);
    expect(shipped.prices.sources).toHaveLength(2);
    expect(shipped.prices.included.doGbSeconds).toBe(400_000);
  });

  it('an estimate over the cap in the config is alerted once', async () => {
    const cfg = {
      minRequestsPerDay: 500,
      capPer100StoresMonthUsd: 0.01,
      prices: NO_ALLOWANCE,
      classes: [
        { id: 'other', match: '.*', budget: { d1RowsRead: 1e9, d1RowsWritten: 1e9, doCalls: 1e9 } },
      ],
    } as Cfg;
    const state = memory();
    const rows = [row('/x', 'GET', 100_000, 1_000_000, 0, 200_000)];
    const first = await run(rows, { cfg, state, stores: 10 });
    expect(first.send).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Estimated cost per 100 stores per month is over its cap' })
    );
    expect((await run(rows, { cfg, state, stores: 10 })).out.alerted).toBe(0);
  });
});
