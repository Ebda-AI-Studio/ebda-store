// @runtime: workers
/**
 * A tool marked "free" runs without a card and without a yes, so it may only READ. Every free tool the assistant has is run over the real services on a
 * real StoreDO + D1 (assistant-world.ts) with every field of its schema filled. Reported: a changed row in either database, a job that was started, a
 * request to the outside, a write through the older database client. The tools come from the adapter, so a new free tool is in the test the day it exists;
 * a tool that could not run is reported too (nothing is skipped in silence).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/feature.service', async orig => {
  const real = await orig<typeof import('../src/services/feature.service')>();
  real.featureService.isFeatureEnabled = (async () => true) as never;
  return real;
});

import { runWithRequestDb } from '@ebda/database';
import type { ToolSpec, TurnCtx } from '@ebda/shared/smart-layer';
import { inngest } from '../src/lib/inngest/client';
import { storeAdapter } from '../src/smart-layer/adapter';
import { loadStoreRegistry } from '../src/smart-layer/registry';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { customerAuthMarkerStatement } from '../src/lib/customer-auth';
import { configureIdentityClient } from '../src/lib/identity-client';
import { idOf, seedWorld } from './assistant-world';
import { FIXED, idTarget, outsideRecords, valueFor } from './assistant-card-cases';

const STORE = '22222222-2222-4222-8222-222222222222';
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const ctx = {
  product: 'store',
  storeId: STORE,
  userId: idTarget.owner,
  role: 'store_admin',
  locale: 'ar',
  now: Date.now(),
  conversationId: 'c1',
  authTime: Math.floor(Date.now() / 1000),
  releaseId: 'r1',
} as TurnCtx;

type Js = { type?: string; properties?: Record<string, Js>; items?: Js };
/** Arguments that must be a real day or a record of the seeded store. */
const KNOWN: Record<string, unknown> = {
  from: '2026-11-01',
  to: '2026-11-30',
  asOf: '2026-11-30',
  documentId: idOf('fiscal_documents'),
  customerId: idOf('_cauth_users'),
  // the account of the seeded orders: its id is the reference list_customers gives
  'get_customer.customerId': idOf('customers'),
};
let n = 0;
const fill = (tool: string, s: Js, path = ''): unknown =>
  s.type === 'object'
    ? Object.fromEntries(
        Object.entries(s.properties ?? {}).map(([k, p]) => [
          k,
          fill(tool, p, path ? `${path}.${k}` : k),
        ])
      )
    : s.type === 'array'
      ? [fill(tool, s.items!, `${path}[]`)]
      : (KNOWN[`${tool}.${path}`] ?? KNOWN[path] ?? valueFor(tool, path, s as never, ++n, 1).value);

const STORAGE = 's3-stub.test'; // STORAGE_ENDPOINT of vitest.workers-do.config.mts
// search_dirty: the search index catches up with changes made BEFORE the question (packages/repo/src/do/search.ts); it holds ids, no shop data
const SKIP = /^(sqlite_|_cf|d1_|__|search_dirty$)|_fts/;
const LIST = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";
/** table -> all rows as text, of both databases */
async function everything(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const names = ((await e.PLATFORM_DB.prepare(LIST).all()).results as Array<{ name: string }>)
    .map(t => t.name)
    .filter(t => !SKIP.test(t));
  const all = await e.PLATFORM_DB.batch(
    names.map(t => e.PLATFORM_DB.prepare(`SELECT * FROM "${t}"`))
  );
  names.forEach((t, i) => out.set(`d1 ${t}`, JSON.stringify(all[i]!.results)));
  const own = await runInDurableObject(e.STORE_DO.get(e.STORE_DO.idFromName(STORE)), (_i, s) =>
    s.storage.sql
      .exec<{ name: string }>(LIST)
      .toArray()
      .filter(t => !SKIP.test(t.name))
      .map(t => [t.name, JSON.stringify(s.storage.sql.exec(`SELECT * FROM "${t.name}"`).toArray())])
  );
  for (const [t, rows] of own) out.set(`do ${t}`, rows!);
  return out;
}

let effects: string[] = [];
/** The older database client: reads answer from the seeded records, anything else is an effect, also when the tool swallows the error. */
const client = (): unknown => {
  const real = outsideRecords(STORE) as Record<string, Record<string, (q?: unknown) => unknown>>;
  const self: unknown = new Proxy(
    {},
    {
      get: (_t, k) => {
        const name = String(k);
        if (name === 'then') return undefined;
        if (name === '$transaction')
          return (x: unknown) =>
            typeof x === 'function' ? x(self) : Promise.all(x as Array<Promise<unknown>>);
        if (name.startsWith('$execute'))
          return async () => void effects.push(`writes: ${name} on the older database`);
        if (name.startsWith('$')) return async () => [];
        return new Proxy(
          {},
          {
            get: (_m, op) => async (q?: unknown) => {
              if (op === 'groupBy') return [];
              if (op === 'aggregate') return { _sum: {}, _count: 0, _avg: {}, _min: {}, _max: {} };
              if (!/^(find|count)/.test(String(op))) effects.push(`writes: ${name}.${String(op)}`);
              return real[name]![String(op)]!(q);
            },
          }
        );
      },
    }
  );
  return self;
};

type Args = Record<string, unknown>;
const without = (a: Args, ...keys: string[]): Args =>
  Object.fromEntries(Object.entries(a).filter(([k]) => !keys.includes(k)));
/** Tools that refuse some mixes of their arguments: every mix they take is run, so both paths are proven to only read. */
const MIXES: Record<string, Array<(a: Args) => Args>> = {
  // the price order and the stock filter or order are two different queries
  list_products: [
    a => ({ ...without(a, 'stock'), sort: 'price_high' }),
    a => ({ ...without(a, 'featured'), sort: 'stock_high' }),
  ],
  // a period takes no search or segment
  list_customers: [
    a => without(a, 'period', 'from', 'to'),
    a => without(a, 'search', 'query', 'segment'),
  ],
};

/** What one free tool did besides reading; `did not run` when it gave no answer. */
async function sideEffects(t: ToolSpec, mix: (a: Args) => Args = a => a): Promise<string[]> {
  effects = [];
  const before = await everything();
  const args = t.args.safeParse(mix(fill(t.name, t.jsonSchema as Js) as Args));
  if (!args.success)
    return [`did not run: ${JSON.stringify(args.error.issues.map(i => [i.path, i.message]))}`];
  try {
    await runWithRequestDb(
      () => client() as never,
      () => t.read!(ctx, args.data as never)
    );
  } catch (err) {
    effects.push(`did not run: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
  }
  const after = await everything();
  for (const [table, rows] of after)
    if (before.get(table) !== rows) {
      effects.push(`writes: ${table}`);
      // which rows, for whoever reads the failure
      const old = new Set(
        (JSON.parse(before.get(table) ?? '[]') as unknown[]).map(r => JSON.stringify(r))
      );
      const changed = (JSON.parse(rows) as unknown[]).filter(r => !old.has(JSON.stringify(r)));
      console.log(`${t.name} changed ${table}: ${JSON.stringify(changed).slice(0, 400)}`);
    }
  return [...new Set(effects)];
}

// the same generated module; only the path differs from the built Worker
await loadStoreRegistry(() => import('../src/cf/modules/assistant-registry.mjs'));
const free = storeAdapter({ storeId: STORE, ai: { run: async () => ({}) } })
  .tools()
  .filter(t => t.policy === 'free');

beforeAll(async () => {
  await seedWorld(STORE, FIXED);
  // store creation writes this marker; without it the first customer lookup adds it, whoever asks
  await customerAuthMarkerStatement<D1PreparedStatement>(e.PLATFORM_DB, STORE).run();
  // the sign-in service: a lookup answers "nobody", every other call is an effect
  configureIdentityClient(
    new Proxy(
      {},
      {
        get: (_t, op) => async () => {
          if (/^get\w*(Brief|s)$/.test(String(op))) return [];
          if (!/^get/.test(String(op))) effects.push(`writes: sign-in service ${String(op)}`);
          return null;
        },
      }
    ) as never
  );
  vi.spyOn(inngest, 'send').mockImplementation(async p => {
    for (const x of [p].flat()) effects.push(`starts: ${x.name}`);
    return { ids: [] };
  });
  vi.stubGlobal('fetch', async (u: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(u, init);
    const { host } = new URL(req.url);
    // asking our own file storage how much is stored is a read
    if (host !== STORAGE || req.method !== 'GET') effects.push(`sends: ${req.method} ${host}`);
    throw new Error('no network in this test');
  });
}, 120_000);
afterAll(() => {
  configureIdentityClient(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('the assistant has free tools to check', () => expect(free.length).toBeGreaterThan(10));

it.each(free.map(t => [t.name, t] as const))('%s only reads', async (_name, t) => {
  for (const mix of MIXES[t.name] ?? [undefined]) expect(await sideEffects(t, mix)).toEqual([]);
});

it('a made-up free tool that writes, starts and sends is reported for each', async () => {
  const bad = {
    ...free[0]!,
    name: 'made_up',
    jsonSchema: { type: 'object', properties: {} },
    args: { safeParse: () => ({ success: true, data: {} }) },
    read: async () => {
      await e.PLATFORM_DB.prepare('UPDATE stores SET name = ? WHERE id = ?')
        .bind('changed', STORE)
        .run();
      await inngest.send({ name: 'made/up', data: {} } as never);
      await fetch('https://mail.example.test/send').catch(() => undefined);
    },
  } as unknown as ToolSpec;
  expect(await sideEffects(bad)).toEqual([
    'starts: made/up',
    'sends: GET mail.example.test',
    'writes: d1 stores',
  ]);
});
