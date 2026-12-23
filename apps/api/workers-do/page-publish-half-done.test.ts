import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { getPageState, publishDraft, saveDraft } from '../src/services/page-builder.service';

// Publishing on a store's Durable Object promotes the revision and writes the live layout in two separate steps (the layout goes
// to D1 and then to the DO over its own call: they cannot share one storage transaction). A fault between them must not leave the
// shop on the old layout with a "nothing to publish" answer to the next press.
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

async function liveStore(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-pub', 'do', 'enterprise')"
  )
    .bind(id)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' }));
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-pub')`,
      id,
      id
    );
  });
}
const liveLayout = async (id: string) =>
  JSON.parse(
    (await sql<{ l: string }>(id, 'SELECT layout_settings AS l FROM store_profile'))[0].l
  ) as Record<string, unknown>;

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  for (const f of ['billing', 'access', 'platform'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  // the two steps of the live layout write, each with a hold the test can close: the D1 step (the directory row; the layout
  // itself has no D1 column, so it is a count) and the DO step (applySettings)
  const wrapped = Object.create(e, {
    STORE_DO: {
      value: {
        idFromName: (n: string) => e.STORE_DO.idFromName(n),
        get: (id: DurableObjectId) => {
          const stub = e.STORE_DO.get(id) as unknown as Record<string, unknown>;
          return new Proxy(stub, {
            get(t, p) {
              if (p === 'applySettings')
                return async (...a: unknown[]) => {
                  await holdAt('do');
                  return (t.applySettings as (...x: unknown[]) => unknown)(...a);
                };
              if (typeof p === 'symbol' || p === 'then') return undefined;
              // every other name is an RPC method of the real stub (it has no `bind`): forward the call
              return (...a: unknown[]) => (t[p] as (...x: unknown[]) => unknown)(...a);
            },
          });
        },
      },
    },
    PLATFORM_DB: {
      value: {
        prepare: (text: string) => {
          const st = e.PLATFORM_DB.prepare(text);
          if (!/^\s*select\s+count\(\*\)[^]*\bfrom\s+"?stores"?/i.test(text)) return st;
          const gated = (inner: D1PreparedStatement): D1PreparedStatement =>
            new Proxy(inner, {
              get(t, p) {
                if (p === 'bind') return (...a: unknown[]) => gated(t.bind(...(a as [])));
                const v = (t as unknown as Record<string, unknown>)[p as string];
                if (p === 'first' || p === 'all' || p === 'run' || p === 'raw')
                  return async (...a: unknown[]) => {
                    await holdAt('d1');
                    return (v as (...x: unknown[]) => unknown).apply(t, a);
                  };
                return typeof v === 'function' ? (v as () => unknown).bind(t) : v;
              },
            });
          return gated(st);
        },
        batch: (s: D1PreparedStatement[]) => e.PLATFORM_DB.batch(s),
        exec: (q: string) => e.PLATFORM_DB.exec(q),
      },
    },
  });
  setCfBindings(wrapped as unknown as CfBindings);
});

// a one-shot hold: the NEXT layout write that reaches `at` stops there until the test lets it go
let hold: { at: 'd1' | 'do'; reached: () => void; release: Promise<void> } | null = null;
async function holdAt(at: 'd1' | 'do') {
  const h = hold;
  if (!h || h.at !== at) return;
  hold = null;
  h.reached();
  await h.release;
}
function armHold(at: 'd1' | 'do') {
  let release!: () => void;
  let reached!: () => void;
  const reachedP = new Promise<void>(r => (reached = r));
  hold = { at, reached, release: new Promise<void>(r => (release = r)) };
  return { reached: reachedP, release };
}

const ARM = `CREATE TRIGGER IF NOT EXISTS fail_layout_write BEFORE UPDATE ON store_profile
  WHEN (SELECT armed FROM layout_fault) = 1
  BEGIN SELECT RAISE(ABORT, 'injected layout write failure'); END`;
const arm = async (S: string, on: boolean) => {
  await sql(S, 'CREATE TABLE IF NOT EXISTS layout_fault (armed INTEGER)');
  await sql(S, 'DELETE FROM layout_fault');
  await sql(S, 'INSERT INTO layout_fault VALUES (?)', on ? 1 : 0);
  await sql(S, ARM);
};
type Doc = { sections: Array<{ id: string; hidden?: boolean }> };
const withHidden = (doc: unknown, id: string, hidden: boolean) => {
  const d = structuredClone(doc) as Doc;
  for (const s of d.sections) if (s.id === id) s.hidden = hidden;
  return d;
};
/** save a draft that hides/shows one section, on top of the page's current state */
async function draftWith(S: string, id: string, hidden: boolean) {
  const st = await inStore(S, () => getPageState(S, 'home'));
  const r = await inStore(S, () =>
    saveDraft({
      storeId: S,
      pageKey: 'home',
      baseRev: st!.rev,
      definition: withHidden(st!.definition, id, hidden),
      userId: null,
    })
  );
  if (!r.ok) throw new Error(`saveDraft: ${r.code} ${JSON.stringify(r.errors ?? r.message)}`);
  return r.value.rev;
}
const press = (S: string, baseRev: number) =>
  inStore(S, () => publishDraft({ storeId: S, pageKey: 'home', baseRev, userId: null }));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return false;
  } catch {
    return true;
  }
};

describe('publish is two writes on a Durable Object store', () => {
  it('the layout write fails once: the next press writes the published layout instead of answering NO_DRAFT', async () => {
    const S = '7b000000-0000-4000-8000-000000000001';
    await liveStore(S);
    const rev1 = await draftWith(S, 'best-sellers', true);
    expect((await press(S, rev1)).ok).toBe(true);
    const layoutA = await liveLayout(S);

    const rev2 = await draftWith(S, 'testimonials', false);
    await arm(S, true);
    expect(await fails(press(S, rev2))).toBe(true); // the revision is promoted, the layout write threw
    await arm(S, false);
    expect(await liveLayout(S)).toEqual(layoutA); // the shop is still on the old layout

    const again = await press(S, rev2);
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(await liveLayout(S)).not.toEqual(layoutA);
  });

  it('a press with nothing to finish still answers NO_DRAFT and writes nothing', async () => {
    const S = '7b000000-0000-4000-8000-000000000002';
    await liveStore(S);
    const rev = await draftWith(S, 'best-sellers', true);
    expect((await press(S, rev)).ok).toBe(true);
    await arm(S, true); // any write to the store row would now throw
    const second = await press(S, rev);
    expect(second.ok).toBe(false);
    expect(!second.ok && second.code).toBe('NO_DRAFT');
    await arm(S, false);
  });

  it('repeated and parallel presses after the fault all end on the published layout', async () => {
    const S = '7b000000-0000-4000-8000-000000000003';
    await liveStore(S);
    const rev1 = await draftWith(S, 'best-sellers', true);
    await press(S, rev1);
    const layoutA = await liveLayout(S);
    const rev2 = await draftWith(S, 'testimonials', false);
    await arm(S, true);
    expect(await fails(press(S, rev2))).toBe(true);
    await arm(S, false);
    const answers = await Promise.all([press(S, rev2), press(S, rev2), press(S, rev2)]);
    expect(answers.some(a => a.ok)).toBe(true);
    for (const a of answers) if (!a.ok) expect(a.code).toBe('NO_DRAFT');
    const layoutB = await liveLayout(S);
    expect(layoutB).not.toEqual(layoutA);
    const later = await press(S, rev2); // and once more, long after
    expect(later.ok || later.code === 'NO_DRAFT').toBe(true);
    expect(await liveLayout(S)).toEqual(layoutB);
  });

  // The repair's layout write is held at a step, a newer revision is published completely, then the repair is let go.
  for (const at of ['d1', 'do'] as const) {
    it(`a newer revision published while the repair is held ${at === 'd1' ? 'before the D1 step' : 'between the D1 step and the DO write'} is the one that stays live`, async () => {
      const S =
        at === 'd1'
          ? '7b000000-0000-4000-8000-000000000005'
          : '7b000000-0000-4000-8000-000000000006';
      await liveStore(S);
      const rev1 = await draftWith(S, 'best-sellers', true);
      await press(S, rev1);
      const rev2 = await draftWith(S, 'testimonials', false);
      await arm(S, true);
      expect(await fails(press(S, rev2))).toBe(true);
      await arm(S, false);
      const layoutB = await liveLayout(S); // still layout of rev 1

      const h = armHold(at);
      const repair = press(S, rev2); // reads rev 2, stops at the hold
      await h.reached;
      const rev3 = await draftWith(S, 'brand-story', true);
      expect((await press(S, rev3)).ok).toBe(true); // rev 3 published completely, layout written
      const layoutC = await liveLayout(S);
      expect(layoutC).not.toEqual(layoutB);
      h.release();
      await repair; // the repair writes rev 2's layout, sees the head moved, writes rev 3's again
      expect(await liveLayout(S)).toEqual(layoutC);
      const rows = await sql<{ rev: number; status: string }>(
        S,
        "SELECT rev, status FROM store_page_revisions WHERE status = 'published'"
      );
      expect(rows.map(r => r.rev)).toEqual([3]);
    });
  }

  it('a late press for an older revision never overwrites a newer one', async () => {
    const S = '7b000000-0000-4000-8000-000000000004';
    await liveStore(S);
    const rev1 = await draftWith(S, 'best-sellers', true);
    await press(S, rev1);
    const rev2 = await draftWith(S, 'testimonials', false);
    await arm(S, true);
    expect(await fails(press(S, rev2))).toBe(true);
    await arm(S, false);
    const rev3 = await draftWith(S, 'brand-story', true); // the editor moved on
    expect((await press(S, rev3)).ok).toBe(true);
    const layoutC = await liveLayout(S);
    const late = await press(S, rev2); // the old tab presses again
    expect(late.ok).toBe(false);
    expect(!late.ok && late.status).toBe(409);
    expect(await liveLayout(S)).toEqual(layoutC);
  });
});
