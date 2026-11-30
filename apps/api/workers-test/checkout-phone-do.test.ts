/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * PR 849 (G12 phone rule): order placement on the production runtime (workerd + a Durable Object store, no Postgres). A buyer's
 * messy-but-real phone is NORMALISED before it is validated and the NORMALISED value is what the order stores; a blank phone
 * places the order with no phone; a hopeless one is a field-level 400 on `shippingAddress.phone` and no order exists. The
 * phone never changes the lines or the totals.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/checkout-phone-do.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown> };
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      mutate(storeId: string, m: unknown): Promise<DoAnswer>;
      query(storeId: string, q: unknown[]): Promise<DoAnswer>;
    };
  };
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
const freshIp = () => `10.81.${(ip >> 8) & 255}.${ip++ & 255}`;
const stub = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
const unwrap = <T>(a: DoAnswer): T => {
  if (!a.ok) throw new Error(`DO refused: ${a.code} ${a.message ?? ''}`);
  return JSON.parse(a.json) as T;
};
async function doRead<T>(storeId: string, model: string, args: Record<string, unknown>) {
  return unwrap<T[]>(await stub(storeId).query(storeId, [{ model, op: 'findMany', args }]))[0];
}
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

describe.skipIf(e.E2E_DB === '1')('checkout phone on a Durable Object store (PR 849)', () => {
  let storeId = '';
  let productId = '';
  let nSession = 0;

  async function place(phone: string | undefined) {
    const h: Record<string, string> = {
      'x-store-id': storeId,
      'x-session-id': `sess-phone-do-${++nSession}`,
    };
    const add = await api('/public/cart/items', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ productId, quantity: 2 }),
    });
    expect(add.status, await add.clone().text()).toBeLessThan(300);
    return api('/public/orders', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Nour',
          lastName: 'Buyer',
          address1: '1 Test St',
          city: 'Cairo',
          country: 'EG',
          ...(phone === undefined ? {} : { phone }),
        },
      }),
    });
  }
  const orderIdOf = (text: string) => {
    const j = JSON.parse(text) as { data: { id?: string; order?: { id: string } } };
    return j.data.order?.id ?? j.data.id!;
  };
  type Row = {
    id: string;
    subtotal: number;
    total: number;
    shippingAddress: { phone?: string | null };
  };
  const rowOf = async (id: string) =>
    (await doRead<Row>(storeId, 'Order', { where: { storeId, id } }))[0]!;
  const itemsOf = async (id: string) =>
    doRead<{ quantity: number; price: number; total: number }>(storeId, 'OrderItem', {
      where: { orderId: id },
    });

  it('fixture: a DO store with a COD method and one product', async () => {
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
        .bind(`phone-do-marker-${i}`, k)
        .run();
    const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-phone-do',
        name: 'Phone Shop',
        slug: 'phone-do-shop',
        operator: true,
      }),
    });
    expect(created.status).toBe(200);
    storeId = ((await created.json()) as { id: string }).id;
    const wrote = await stub(storeId).mutate(storeId, {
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
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true);
    productId = crypto.randomUUID();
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
            name: 'Gold ring',
            nameAr: 'خاتم ذهب',
            slug: 'phone-do-0',
            sku: 'SKU-P0',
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
  }, 120_000);

  // a different subscriber number per case: the per-buyer open-hold cap (TOO_MANY_OPEN_HOLDS) counts unpaid COD orders by phone
  // the same cart each time: the phone must not move a line or a total
  let baseline: { subtotal: number; total: number } | null = null;
  const CASES: Array<[string, string, string]> = [
    ['(a) Arabic-Indic digits', '٠١٠٠١٢٣٤٥٦٧', '01001234567'],
    ['(b) spaces and dashes', '0100 123-4568', '01001234568'],
    ['(c) 0020 prefix', '0020 100 123 4569', '+201001234569'],
    ['(c) +20 prefix', '+20 (100) 123 4570', '+201001234570'],
    ['(f) an extension after the number', '01001234571 ext 2', '01001234571'],
  ];
  for (const [label, typed, stored] of CASES) {
    it(`${label}: ${JSON.stringify(typed)} places the order and stores ${stored}`, async () => {
      const res = await place(typed);
      const text = await res.text();
      expect(res.status, text).toBeLessThan(300);
      const id = orderIdOf(text);
      const o = await rowOf(id);
      // order storage turns an Egyptian mobile into E.164 (ruling MONEYB-7); what matters is it is the NORMALISED number
      const phone = o.shippingAddress.phone ?? '';
      expect(phone.replace(/^\+20/, '0')).toBe(stored.replace(/^\+20/, '0'));
      expect(phone).toMatch(/^\+?[0-9]+$/);
      expect(phone).not.toMatch(/ext|\s|-|[٠-٩]/);
      // lines and totals are the same as every other order for this cart
      const items = await itemsOf(id);
      expect(items.map(i => [i.quantity, i.price, i.total])).toEqual([[2, 5000, 10000]]);
      expect(o.subtotal).toBe(10000);
      baseline ??= { subtotal: o.subtotal, total: o.total };
      expect({ subtotal: o.subtotal, total: o.total }).toEqual(baseline);
    }, 60_000);
  }

  it('(d) a blank phone places the order and stores no phone (never an empty string)', async () => {
    for (const blank of ['', '   ']) {
      const res = await place(blank);
      const text = await res.text();
      expect(res.status, text).toBeLessThan(300);
      const o = await rowOf(orderIdOf(text));
      expect(o.shippingAddress.phone ?? null).toBeNull();
      expect(o.subtotal).toBe(10000);
      expect(o.total).toBe(baseline!.total);
    }
  }, 60_000);

  it('(e) a clearly invalid phone is a field-level 400 on shippingAddress.phone and no order is made', async () => {
    const before = (await doRead<{ id: string }>(storeId, 'Order', { where: { storeId } })).length;
    for (const bad of ['12345', 'call me', 'a@b.com']) {
      const res = await place(bad);
      const text = await res.text();
      expect(res.status, text).toBe(400);
      const body = JSON.parse(text) as {
        error: { code: string; details: Record<string, string[]> };
      };
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details['shippingAddress.phone']).toEqual(['Invalid phone number']);
    }
    const after = (await doRead<{ id: string }>(storeId, 'Order', { where: { storeId } })).length;
    expect(after).toBe(before);
  }, 60_000);
});
