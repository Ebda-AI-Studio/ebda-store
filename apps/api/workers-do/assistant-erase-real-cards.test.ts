/** Shopper erasure over cards made by the REAL customer tools (real services, StoreDO, D1), two customers on every card: one is erased, the other stays readable. */
import { env, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../src/services/feature.service', async orig => {
  const real = await orig<typeof import('../src/services/feature.service')>();
  real.featureService.isFeatureEnabled = (async () => true) as never;
  return real;
});
import { runWithRequestDb } from '@ebda/database';
import type { TurnCtx } from '@ebda/shared/smart-layer';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { changeTools } from '../src/smart-layer/tools/change-tools';
import { FIXED, idTarget, outsideRecords } from './assistant-card-cases';
import { idOf, seedWorld, wordOf } from './assistant-world';

const STORE = '22222222-2222-4222-8222-222222222222';
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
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
const CARDS: Record<string, (id: (i: number) => string) => unknown> = {
  loyalty_award_points: id => ({ customerIds: [id(1), id(2)], points: 25 }),
  customer_group_update: id => ({
    groupId: idOf('customer_groups', 1),
    customerIds: [id(1), id(2)],
  }),
};
const person = (i: number) => wordOf('customers', 'first_name', i);

beforeAll(async () => {
  await seedWorld(STORE, {
    ...FIXED,
    // the account and its CRM row share one id here, so each tool finds the person by the id it takes
    customers: { user_id: (i: number) => idOf('customers', i), group_id: null },
  } as never);
  // a shop created on its Durable Object keeps its shoppers' accounts there: the same two people, under the same ids and names
  for (const i of [1, 2]) {
    const res = await stub().authOp(
      STORE,
      'register',
      encodeRpc({
        id: idOf('customers', i),
        email: `c${i}@example.test`,
        passwordHash: 'x'.repeat(60),
        firstName: person(i),
        lastName: wordOf('customers', 'last_name', i),
        verification: {
          tokenHash: String(i).repeat(64),
          expiresAt: Date.now() + 3_600_000,
          rowId: `v-${i}`,
        },
      })
    );
    expect(res).toMatchObject({ ok: true });
  }
}, 60_000);

it('only the erased customer leaves the cards of the real tools', async () => {
  for (const [name, args] of Object.entries(CARDS)) {
    const tool = changeTools().find(t => t.name === name)!;
    const parsed = tool.args.parse(args(i => idOf('customers', i))) as never;
    const draft = await runWithRequestDb(
      () => outsideRecords(STORE) as never,
      () => tool.preview!(ctx, parsed)
    );
    expect(JSON.stringify(draft.rows), name).toContain(person(1)); // the card really names both
    expect(JSON.stringify(draft.rows), name).toContain(person(2));
    await stub().smartLayerOp(
      STORE,
      'putPreview',
      JSON.stringify([
        {
          id: name,
          storeId: STORE,
          userId: idTarget.owner,
          turnId: 't',
          tool: name,
          args: parsed,
          draft,
          policy: 'confirm',
          reasons: [],
          undo: tool.undo,
          payloadHash: 'h',
          createdAt: Date.now(),
          releaseId: 'r',
          status: 'applied',
        },
      ])
    );
  }
  const res = (await stub().moneyOp(
    STORE,
    'eraseShopper',
    encodeRpc({
      userId: idOf('customers', 1),
      role: 'customer',
      email: null,
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: 'system',
      capWindowMs: 1,
    })
  )) as { ok: boolean };
  expect(res).toMatchObject({ ok: true });
  const rows = await runInDurableObject(stub(), (_i, s) =>
    s.storage.sql.exec<{ id: string; json: string }>('SELECT id, json FROM sl_previews').toArray()
  );
  expect(rows).toHaveLength(Object.keys(CARDS).length);
  for (const r of rows) {
    expect(r.json.includes(person(1)), `${r.id}: the erased customer`).toBe(false);
    expect(r.json.includes(person(2)), `${r.id}: the other customer`).toBe(true);
  }
});
