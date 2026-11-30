/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * COD courier statement -> ledger (plan 2026-11-14-gateway-payout-postings, journal shape B) through the built Worker with
 * Postgres absent (Ruling NZ-ACCT-1 style): POST /stores/:id/cod-reconciliation/import on a Durable Object store posts ONE
 * balanced `cod_remittance` entry in the import's own section; a replay posts nothing; the route answers with the journal
 * result; and the whole thing never reaches the Postgres client (`/__dev/pg-reaches`).
 *
 * Run: npm run -w apps/api cf:gen-route-table && npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/cod-statement-journal.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> };
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: { idFromName(n: string): unknown; get(id: unknown): unknown };
};
const BASE = 'https://api.ebda.app/api/v1';
const MARKER_KEYS = [
  'platform_cutover.billing',
  'platform_cutover.access',
  'platform_cutover.platform',
  'platform_cutover.inbox',
  'platform_cutover.ai-usage',
  'platform_cutover.analytics',
  'platform_cutover.payments',
  'platform_cutover.ops',
  'platform_cutover.audit',
  'customer_auth_cutover.__all',
];
let ip = 0;
const freshIp = () => `10.83.${(ip >> 8) & 255}.${ip++ & 255}`;
const api = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  e.API.fetch(`${BASE}${path}`, {
    ...init,
    redirect: 'manual',
    headers: {
      'cf-connecting-ip': freshIp(),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
async function pgReaches(reset = false): Promise<Array<{ label: string; stack: string }>> {
  const r = await e.API.fetch(`https://api.ebda.app/__dev/pg-reaches${reset ? '?reset=1' : ''}`);
  return ((await r.json()) as { reaches: Array<{ label: string; stack: string }> }).reaches;
}
const reachReport = (r: Array<{ label: string; stack: string }>) =>
  r.map(x => `${x.label} @ ${x.stack.split('\n').find(l => l.includes('/src/')) ?? ''}`).join('\n');

describe.skipIf(e.E2E_DB === '1')(
  'COD statement import posts the ledger entry, Postgres absent',
  () => {
    const owner = 'owner-cod-j';
    let storeId = '';
    let merchant: Record<string, string> = {};
    type Answer = { ok: true; json: string } | { ok: false; code: string; message?: string };
    const stub = () =>
      e.STORE_DO.get(e.STORE_DO.idFromName(storeId)) as {
        mutate(storeId: string, m: unknown): Promise<Answer>;
        query(storeId: string, q: unknown[]): Promise<Answer>;
      };
    const unwrap = <T>(a: Answer): T => {
      if (!a.ok) throw new Error(`DO refused: ${a.code} ${a.message ?? ''}`);
      return JSON.parse(a.json) as T;
    };
    const read = async <T>(model: string, args: Record<string, unknown>) =>
      unwrap<T[][]>(await stub().query(storeId, [{ model, op: 'findMany', args }]))[0];
    let nSession = 0;
    /** A real storefront checkout (cart line, POST /public/orders, COD payment row): left UNPAID. */
    async function codOrder(productId: string, phone: string): Promise<string> {
      const h = { 'x-store-id': storeId, 'x-session-id': `sess-cod-j-${++nSession}` };
      const add = await api('/public/cart/items', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ productId, quantity: 1 }),
      });
      expect(add.status, await add.clone().text()).toBeLessThan(300);
      const res = await api('/public/orders', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({
          paymentMethod: 'cod',
          shippingAddress: {
            firstName: 'Nour',
            lastName: 'Buyer',
            address1: '1 Test St',
            city: 'Cairo',
            phone,
            country: 'EG',
          },
        }),
      });
      const text = await res.text();
      expect(res.status, text).toBeLessThan(300);
      const j = JSON.parse(text) as { data: { id?: string; order?: { id: string } } };
      const orderId = j.data.order?.id ?? j.data.id!;
      const pay = await api('/payments/create', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ orderId, provider: 'cod' }),
      });
      expect(pay.status, await pay.clone().text()).toBe(200);
      return orderId;
    }

    it('fixture: a DO store with two delivered, cash-collected COD orders', async () => {
      await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
      for (const p of DEFAULT_PLAN_SEEDS)
        await e.PLATFORM_DB.prepare(
          'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
        )
          .bind(
            `plan-${p.code}`,
            p.code,
            p.nameEn,
            p.nameAr,
            p.featureTier,
            JSON.stringify(p.limits),
            p.priceMonthlyMinor,
            p.priceYearlyMinor
          )
          .run();
      for (const [i, k] of MARKER_KEYS.entries())
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
        )
          .bind(`cod-j-marker-${i}`, k)
          .run();
      const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: owner,
          name: 'COD Shop',
          slug: 'cod-j-shop',
          operator: true,
        }),
      });
      expect(created.status).toBe(200);
      storeId = ((await created.json()) as { id: string }).id;
      await e.PLATFORM_DB.prepare(
        "UPDATE store_subscriptions SET plan_code = 'pro', status = 'active' WHERE store_id = ?1"
      )
        .bind(storeId)
        .run();
      for (const key of ['shipping_carriers', 'accounting.basic'])
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
        )
          .bind(`cod-j-${key}`, storeId, key, Date.now())
          .run();
      await authState(`user:tv:${owner}`, [['set', `user:tv:${owner}`, '0', {}]]);
      merchant = {
        authorization: `Bearer ${await accessToken({ userId: owner, jti: 'j-cod-j', role: 'store_admin', storeId })}`,
        'x-store-id': storeId,
      };
      const productId = crypto.randomUUID();
      const now = Date.now();
      const seeded = await e.API.fetch(`${BASE}/internal/store-do/${storeId}/seed`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer workers-test-seed-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          products: [
            {
              id: productId,
              storeId,
              name: 'Ring',
              nameAr: 'خاتم',
              slug: 'cod-j-0',
              sku: 'CJ-0',
              price: 5000,
              costPrice: 2000,
              inventory: 100,
              status: 'active',
              createdAt: now,
              updatedAt: now,
            },
          ],
        }),
      });
      expect(seeded.status, await seeded.clone().text()).toBe(200);
      const w = await stub().mutate(storeId, {
        ops: [
          {
            model: 'PaymentConfig',
            op: 'create',
            args: {
              data: {
                id: crypto.randomUUID(),
                storeId,
                provider: 'cod',
                isEnabled: true,
                isDefault: true,
                testMode: true,
                displayName: 'cod',
              },
            },
          },
        ],
      });
      expect(w.ok, JSON.stringify(w)).toBe(true);
      for (const i of [0, 1]) {
        const orderId = await codOrder(productId, `+2010000001${i}0`);
        const o = (await read<{ total: number }>('Order', { where: { id: orderId } }))[0];
        // delivered on a COD order: the merchant route collects the cash (MONEYB-7), the sale then posts DR 1020
        const del = await api(`/stores/${storeId}/orders/${orderId}/status`, {
          method: 'PUT',
          headers: merchant,
          body: JSON.stringify({ status: 'delivered' }),
        });
        expect(del.status, await del.clone().text()).toBeLessThan(300);
        const m = await stub().mutate(storeId, {
          ops: [
            {
              model: 'Shipment',
              op: 'create',
              args: {
                data: {
                  id: `cj-sh${i}`,
                  storeId,
                  orderId,
                  carrier: 'bosta',
                  trackingNumber: `T${i + 1}`,
                  status: 'delivered',
                  codAmount: o.total,
                  pickupAddress: {},
                  deliveryAddress: {},
                },
              },
            },
          ],
        });
        expect(m.ok, JSON.stringify(m)).toBe(true);
      }
    }, 180_000);

    it('import: orders paid, ONE balanced entry, replay posts nothing, zero Postgres reaches', async () => {
      const orders = await read<{ id: string; total: number; paymentStatus: string }>('Order', {
        where: { storeId },
        orderBy: { orderNumber: 'asc' },
      });
      expect(orders).toHaveLength(2);
      const pounds = (m: number) => (m / 100).toFixed(2);
      const [t1, t2] = orders.map(o => o.total);
      // the order/created fan-out Inngest runs in production: the sales post DR 1020
      for (const o of orders) {
        const ran = await e.API.fetch('https://api.ebda.app/__dev/run-event', {
          method: 'POST',
          body: JSON.stringify({
            name: 'order/created',
            data: { orderId: o.id, storeId, paymentMethod: 'cod' },
          }),
        });
        expect(ran.status, await ran.clone().text()).toBe(200);
      }
      await pgReaches(true);
      const csv = `tracking_number,collected,fee,date,reference\nT1,${pounds(t1)},1.00,2026-10-01,L1\nT2,${pounds(t2)},0.50,2026-10-01,L2\nT9,7.00,0.20,2026-10-01,L9\n`;
      const post = () =>
        api(`/stores/${storeId}/cod-reconciliation/import`, {
          method: 'POST',
          headers: merchant,
          body: JSON.stringify({ carrier: 'bosta', csv }),
        });
      const r = await post();
      const text = await r.text();
      expect(r.status, text).toBe(200);
      const data = JSON.parse(text).data;
      expect(data).toMatchObject({ inserted: 3, duplicates: 0, unmatched: 1 });
      expect(data.journal).toMatchObject({
        posted: true,
        applied: t1 + t2,
        unapplied: 700,
        fees: 100 + 50 + 20,
        bank: t1 + t2 + 700 - 170,
      });
      expect(
        (await read<{ paymentStatus: string }>('Order', { where: { storeId } })).map(
          o => o.paymentStatus
        )
      ).toEqual(['paid', 'paid']);
      const entries = unwrap<
        Array<Array<{ id: string; lines: Array<{ debit: number; credit: number }> }>>
      >(
        await stub().query(storeId, [
          {
            model: 'JournalEntry',
            op: 'findMany',
            args: { where: { storeId, source: 'cod_remittance' }, include: { lines: true } },
          },
        ])
      )[0];
      expect(entries).toHaveLength(1);
      const dr = entries[0].lines.reduce((x, l) => x + l.debit, 0);
      const cr = entries[0].lines.reduce((x, l) => x + l.credit, 0);
      expect(dr).toBe(cr);
      expect(dr).toBe(t1 + t2 + 700);
      // clearing ties to the order ledger: the sales debited 1020 t1 + t2, the statement credited the same
      const accounts = await read<{ id: string; code: string }>('Account', { where: { storeId } });
      const lines = unwrap<Array<Array<{ accountId: string; debit: number; credit: number }>>>(
        await stub().query(storeId, [
          {
            model: 'JournalLine',
            op: 'findMany',
            args: { where: { entry: { storeId } } },
          },
        ])
      )[0];
      const net = (code: string) =>
        lines
          .filter(l => accounts.find(a => a.id === l.accountId)?.code === code)
          .reduce((x, l) => x + l.debit - l.credit, 0);
      expect(net('1020')).toBe(0);
      expect(net('2170')).toBe(-700);
      expect(net('1030')).toBe(t1 + t2 + 700 - 170);
      const again = await post();
      const againData = JSON.parse(await again.text()).data;
      expect(againData).toMatchObject({ inserted: 0, duplicates: 3 });
      expect(againData.journal).toMatchObject({ posted: false, skipped: 'no_new_lines' });
      expect(
        (await read('JournalEntry', { where: { storeId, source: 'cod_remittance' } })).length
      ).toBe(1);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 120_000);
  }
);
