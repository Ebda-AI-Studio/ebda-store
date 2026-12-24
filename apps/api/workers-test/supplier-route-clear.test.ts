/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doRead } from './do-read';

// RETIRE-PG (row 1083): the three cases of tests/integration/accounting/supplier-route-clear.test.ts (issue 1576) through the REAL
// PATCH handler on the built Worker: sign-in, plan gate, body schema, service and StoreDO. `null` clears a column, an omitted key
// leaves it alone. The service cases stay in workers-do/accounting-suppliers.test.ts.
const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
};
const FILLED = {
  nameAr: 'المطلق للتجارة',
  contactName: 'Fahad',
  phone: '+96550000000',
  email: 'sales@almutlaq.example',
  notes: 'Delivers Sundays',
  notesAr: 'يوصل الأحد',
} as const;
const CLEARABLE = Object.keys(FILLED) as (keyof typeof FILLED)[];

let m: Merchant;
const create = async (name: string) => {
  const r = await call(`/stores/${m.storeId}/suppliers`, {
    method: 'POST',
    token: m.token,
    body: { name, ...FILLED },
  });
  expect(r.status, r.text).toBe(201);
  return r.json.data.id as string;
};
const patch = (supplierId: string, body: Record<string, unknown>) =>
  call(`/stores/${m.storeId}/suppliers/${supplierId}`, { method: 'PATCH', token: m.token, body });
const row = async (supplierId: string) =>
  (await doRead(m.storeId, 'Supplier', { where: { id: supplierId } }))[0]!;

describe('PATCH supplier on the Worker: an emptied optional field clears the column (issue 1576)', () => {
  beforeAll(async () => {
    m = await bootstrapMerchant('supclr', {
      afterCreate: async sid => {
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
        )
          .bind(`supclr-${sid}`, sid, 'accounting.basic', Date.now())
          .run();
      },
    });
  }, 120_000);

  it("the edit form's payload with every optional field emptied: 200 and every column NULL", async () => {
    const id = await create('Al-Mutlaq Trading');
    const before = await row(id);
    for (const f of CLEARABLE) expect(before[f], f).toBeTruthy(); // there was something to clear
    const res = await patch(id, {
      name: 'Al-Mutlaq Trading',
      nameAr: null,
      contactName: null,
      phone: null,
      email: null,
      paymentTerms: 'net30',
      leadTimeDays: 14,
      notes: null,
      notesAr: null,
    });
    expect(res.status, res.text).toBe(200);
    const after = await row(id);
    for (const f of CLEARABLE) expect(after[f], f).toBeNull();
    expect(after.leadTimeDays).toBe(14);
    expect(after.name).toBe('Al-Mutlaq Trading');
  });

  it('an omitted key leaves the stored value untouched', async () => {
    const id = await create('Keep Me');
    const res = await patch(id, { notes: null });
    expect(res.status, res.text).toBe(200);
    const after = await row(id);
    expect(after.notes).toBeNull();
    expect(after.nameAr).toBe(FILLED.nameAr);
    expect(after.email).toBe(FILLED.email);
  });

  it('null on the required name is refused with 422 and writes nothing', async () => {
    const id = await create('Required Name');
    const res = await patch(id, { name: null, notes: null });
    expect(res.status, res.text).toBe(422);
    const after = await row(id);
    expect(after.name).toBe('Required Name');
    expect(after.notes).toBe(FILLED.notes);
  });
});
