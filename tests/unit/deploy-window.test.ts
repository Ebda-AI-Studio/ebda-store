/**
 * The first minutes after an API deploy (alerts #693, #713, #714): they are left out of the hourly speed alert, a slowdown that lasts
 * longer still pages, and the new version wakes the sign-in state once.
 */
import { describe, expect, it, vi } from 'vitest';
import { deployExclusionSql, noteDeploymentOnce } from '../../apps/api/src/lib/deploy-window';
import { runRequestBudgetAlert } from '../../apps/api/src/lib/request-budget-alert';
import { warmAuthState } from '../../apps/api/src/cf/auth-state-client';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MIN = 60_000;

function fakeKv() {
  const map = new Map<string, string>();
  return {
    get: async (k: string) => map.get(k) ?? null,
    put: async (k: string, v: string) => void map.set(k, v),
  };
}
/** One request on an isolate that runs version `id`, waited to the end. */
async function request(
  note: typeof noteDeploymentOnce,
  kv: ReturnType<typeof fakeKv>,
  ns: never,
  id: string,
  at: number
) {
  const pending: Promise<unknown>[] = [];
  const env = { CF_VERSION_METADATA: { id }, KV_CACHE: kv, AUTH_STATE: ns };
  note(env as never, { waitUntil: p => void pending.push(p) }, at);
  await Promise.all(pending);
}
/** A new isolate: its own memory of what it has already noted. */
async function isolate() {
  vi.resetModules();
  return (await import('../../apps/api/src/lib/deploy-window')).noteDeploymentOnce;
}
let version = 0;
async function kvWithDeploys(...minutesAgo: number[]) {
  const kv = fakeKv();
  for (const m of minutesAgo)
    await request(noteDeploymentOnce, kv, fakeNamespace().ns, `deploy-${++version}`, NOW - m * MIN);
  return kv;
}

/** Stands in for Analytics Engine: one request per second of the last hour; applies the query's own excluded ranges. */
function analytics(
  slow: (minutesAgo: number) => boolean,
  broken: (minutesAgo: number) => boolean = () => false
) {
  return (async (_url: unknown, init?: { body?: unknown }) => {
    const sql = String(init?.body);
    const ranges = [...sql.matchAll(/>= (\d+) AND toUnixTimestamp\(timestamp\) < (\d+)/g)].map(
      m => [Number(m[1]), Number(m[2])] as const
    );
    const ms: number[] = [];
    let errors = 0;
    for (let s = 1; s <= 3600; s++) {
      const t = NOW / 1000 - s;
      if (ranges.some(([a, b]) => t >= a && t < b)) continue;
      ms.push(slow(s / 60) ? 3000 : 100);
      if (broken(s / 60)) errors++;
    }
    ms.sort((a, b) => a - b);
    const p95 = ms[Math.floor(ms.length * 0.95)];
    return Response.json({
      data: [{ route: '/r', requests: ms.length, p95_ms: p95, errors_5xx: errors }],
    });
  }) as unknown as typeof fetch;
}
async function alerts(
  kv: ReturnType<typeof fakeKv>,
  slow: (minutesAgo: number) => boolean,
  broken?: (minutesAgo: number) => boolean
) {
  const send = vi.fn(async () => 'sent' as const);
  await runRequestBudgetAlert(
    { accountId: 'a', token: 't' },
    analytics(slow, broken),
    send,
    undefined,
    () => deployExclusionSql(kv, NOW)
  );
  return send.mock.calls.length;
}

describe('the speed alert after a deploy', () => {
  // deployed 30 minutes ago; slow for the 4 minutes after it (240 of 3600 requests: over 5 %, so it pages today)
  const coldStart = (m: number) => m <= 30 && m > 26;

  it('a cold start inside the window does not page', async () => {
    expect(await alerts(await kvWithDeploys(30), coldStart)).toBe(0);
  });
  it('the same slowness with no known deploy pages: nothing is left out on a guess', async () => {
    expect(await alerts(fakeKv(), coldStart)).toBe(1);
  });
  it('a slowdown that outlasts the window still pages', async () => {
    expect(await alerts(await kvWithDeploys(30), m => m <= 30 && m > 15)).toBe(1);
  });
  it('a deploy that breaks only its first minutes still pages: errors count every minute', async () => {
    const fine = () => false;
    expect(await alerts(await kvWithDeploys(30), fine, coldStart)).toBe(1);
  });
  it('an alerted route with no speed figure outside the window is not taken as recovered', async () => {
    const all = { route: '/r', requests: 3600, p95_ms: 3000, errors_5xx: 0 };
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) =>
      Response.json({
        data: String(init?.body).includes('AND NOT') ? [] : [all],
      })) as unknown as typeof fetch;
    const put = vi.fn(async () => undefined);
    const kv = await kvWithDeploys(30);
    await runRequestBudgetAlert(
      { accountId: 'a', token: 't' },
      fetchImpl,
      vi.fn(async () => 'sent' as const),
      { get: async () => ['/r'], put },
      () => deployExclusionSql(kv, NOW)
    );
    expect(put).toHaveBeenCalledWith(['/r']);
  });
  it('many deploys never blank the hour: at most four are left out', async () => {
    const kv = await kvWithDeploys(55, 45, 35, 25, 15, 5);
    const sql = await deployExclusionSql(kv, NOW);
    const ranges = [...sql.matchAll(/>= (\d+) AND toUnixTimestamp\(timestamp\) < (\d+)/g)];
    expect(ranges).toHaveLength(4);
    expect(ranges.reduce((s, r) => s + Number(r[2]) - Number(r[1]), 0)).toBeLessThanOrEqual(
      20 * 60
    );
    expect(await alerts(kv, () => true)).toBe(1);
  });
  it('a deploy older than the hour is not in the query', async () => {
    expect(await deployExclusionSql(await kvWithDeploys(120), NOW)).toBe('');
  });
  it('an unreadable record leaves nothing out', async () => {
    const kv = { get: async () => 'not json', put: async () => undefined };
    expect(await deployExclusionSql(kv, NOW)).toBe('');
  });
});

/** Records every instance an empty batch reaches. */
function fakeNamespace() {
  const woken: Array<{ name: string; ops: unknown[] }> = [];
  const ns = {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      apply: async (ops: unknown[]) => {
        woken.push({ name: String(id), ops });
        return [];
      },
    }),
  };
  return { ns: ns as never, woken };
}

describe('waking the sign-in state after a deploy', () => {
  it('reaches all 32 auth shards and all cache-generation instances once, with no operation', async () => {
    const { ns, woken } = fakeNamespace();
    await warmAuthState(ns);
    expect(new Set(woken.map(w => w.name)).size).toBe(32 + 1 + 64);
    expect(woken).toHaveLength(97);
    expect(woken.every(w => w.ops.length === 0)).toBe(true);
  });
  it('happens once per version, however many requests arrive', async () => {
    const { ns, woken } = fakeNamespace();
    const kv = fakeKv();
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const env = { CF_VERSION_METADATA: { id: 'version-a' }, KV_CACHE: kv, AUTH_STATE: ns };
    noteDeploymentOnce(env as never, ctx, NOW);
    noteDeploymentOnce(env as never, ctx, NOW);
    await Promise.all(pending);
    expect(pending).toHaveLength(1);
    expect(woken).toHaveLength(97);
    // a second isolate of the same version reads the record and does nothing
    await request(await isolate(), kv, ns, 'version-a', NOW + MIN);
    expect(woken).toHaveLength(97);
  });

  it('two isolates that see the new version together wake once each and never again', async () => {
    const { ns, woken } = fakeNamespace();
    const kv = fakeKv();
    const [first, second] = [await isolate(), await isolate()];
    await Promise.all([
      request(first, kv, ns, 'version-b', NOW),
      request(second, kv, ns, 'version-b', NOW + 1),
    ]);
    expect(woken).toHaveLength(2 * 97);
    await request(await isolate(), kv, ns, 'version-b', NOW + MIN);
    expect(woken).toHaveLength(2 * 97);
    expect(JSON.parse((await kv.get('deploy-window:seen'))!)).toHaveLength(1);
  });
  it('a refused KV write wakes nothing, fails no request and is not tried again', async () => {
    const { ns, woken } = fakeNamespace();
    const put = vi.fn(async () => {
      throw new Error('429 Too Many Requests');
    });
    const env = {
      CF_VERSION_METADATA: { id: 'version-c' },
      KV_CACHE: { get: async () => null, put },
      AUTH_STATE: ns,
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    noteDeploymentOnce(env as never, ctx, NOW);
    noteDeploymentOnce(env as never, ctx, NOW);
    await expect(Promise.all(pending)).resolves.toBeDefined();
    expect(put).toHaveBeenCalledTimes(1);
    expect(woken).toHaveLength(0);
  });
});
