/// <reference types="@cloudflare/vitest-pool-workers/types" />
// @runtime: workers
/**
 * PROOF-TESTS-1217 row 721 (and the payment-link sub-item of row 3155): the payment route refuses to open a payment on an order
 * that is closed. Through the BUILT Worker, the way the storefront calls it (POST /payments/create after a real checkout), with the
 * store on D1 + its StoreDO (Postgres absent, as in production):
 *   - a cancelled order: 409 ORDER_NOT_PAYABLE for cash on delivery AND for a gateway (a payment link), and NO payment row is written
 *   - a refunded order: the same answer
 *   - a paid order: 409 ORDER_ALREADY_PAID (the checkout turns that into the confirmation page)
 *   - the open order of the same shop still pays (the guard is not a blanket refusal)
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/payment-link-closed-order-1217.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };
const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  ENCRYPTION_KEY: string;
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> };
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      mutate(storeId: string, m: unknown): Promise<DoAnswer>;
      query(storeId: string, q: unknown[]): Promise<DoAnswer>;
      moneyOp(storeId: string, op: string, argsJson: string, key?: string): Promise<DoAnswer>;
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
];

let ip = 0;
const freshIp = () => `10.78.${(ip >> 8) & 255}.${ip++ & 255}`;

/** `encryption.service.ts` byte for byte: base64(salt 32 | iv 16 | tag 16 | ciphertext), AES-256-GCM, PBKDF2(sha256(key)). */
function encrypt(plain: string): string {
  const key = createHash('sha256').update(e.ENCRYPTION_KEY).digest();
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const c = createCipheriv('aes-256-gcm', pbkdf2Sync(key, salt, 10000, 32, 'sha256'), iv, {
    authTagLength: 16,
  });
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([salt, iv, c.getAuthTag(), enc]).toString('base64');
}

const stub = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
const unwrap = <T>(a: DoAnswer): T => {
  if (!a.ok) throw new Error(`DO refused: ${a.code} ${a.message ?? ''}`);
  return JSON.parse(a.json) as T;
};
const rows = async <T>(storeId: string, model: string, where: Record<string, unknown>) =>
  unwrap<T[][]>(
    await stub(storeId).query(storeId, [{ model, op: 'findMany', args: { where } }])
  )[0]!;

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

describe.skipIf(e.E2E_DB === '1')('payment link on a closed order (Durable Object store)', () => {
  let storeId = '';
  let productId = '';
  let n = 0;

  /** A real checkout through the storefront API: cart line, then POST /public/orders (cash on delivery: the order stays unpaid). */
  async function placeOrder(): Promise<string> {
    const session = `sess-closed-${++n}`;
    const h = { 'x-store-id': storeId, 'x-session-id': session };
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
          firstName: 'Closed',
          lastName: 'Order',
          address1: '1 Test St',
          city: 'Cairo',
          phone: `+2010${String(5_000_000 + n).padStart(8, '0')}`,
          country: 'EG',
        },
      }),
    });
    const text = await res.text();
    expect(res.status, text).toBeLessThan(300);
    const j = JSON.parse(text) as { data: { id?: string; order?: { id: string } } };
    return j.data.order?.id ?? j.data.id!;
  }
  const create = (orderId: string, provider: string) =>
    api('/payments/create', {
      method: 'POST',
      headers: { 'x-store-id': storeId, 'x-session-id': `sess-closed-${n}` },
      body: JSON.stringify({ orderId, provider }),
    });
  /** An order's money moves only through the store's own operations (the same ones the admin and the jobs call). */
  const money = async (_orderId: string, op: string, args: object) =>
    unwrap<Record<string, unknown>>(await stub(storeId).moneyOp(storeId, op, JSON.stringify(args)));
  const refusal = async (res: Response) => {
    const text = await res.text();
    expect(res.status, text).toBe(409);
    return (JSON.parse(text) as { success: boolean; error: { code: string } }).error.code;
  };

  it('fixture: a store on D1 + its DO, cash on delivery and a gateway, a product', async () => {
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
        .bind(`closed-marker-${i}`, k)
        .run();
    const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-closed',
        name: 'Closed Shop',
        slug: 'closed-shop',
        operator: true,
      }),
    });
    expect(created.status).toBe(200);
    storeId = ((await created.json()) as { id: string }).id;
    const now = Date.now();
    const cfg = (provider: string, extra: Record<string, unknown>) => ({
      model: 'PaymentConfig',
      op: 'create',
      args: {
        data: {
          id: crypto.randomUUID(),
          storeId,
          provider,
          isEnabled: true,
          isDefault: provider === 'paymob',
          testMode: true,
          displayName: provider,
          ...extra,
        },
      },
    });
    const wrote = await stub(storeId).mutate(storeId, {
      ops: [
        cfg('cod', {}),
        cfg('paymob', {
          apiKey: encrypt('sk_test_closed'),
          secretKey: encrypt('paymob-api-key'),
          webhookSecret: encrypt('paymob-test-hmac-secret'),
          settings: { publicKey: 'pk_test_closed', integrationIds: { card: 1001 } },
        }),
      ],
    });
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true);
    productId = crypto.randomUUID();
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
            name: 'Closed Product',
            slug: 'closed-product',
            price: 5000,
            inventory: 100,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
    });
    expect(seeded.status).toBe(200);
  }, 120_000);

  it('a cancelled order: 409 ORDER_NOT_PAYABLE for cash on delivery and for a gateway link, and no payment row is written', async () => {
    const orderId = await placeOrder();
    unwrap(await stub(storeId).moneyOp(storeId, 'cancel', JSON.stringify({ orderId })));
    expect(await refusal(await create(orderId, 'cod'))).toBe('ORDER_NOT_PAYABLE');
    expect(await refusal(await create(orderId, 'paymob'))).toBe('ORDER_NOT_PAYABLE');
    expect(await rows(storeId, 'Payment', { orderId })).toEqual([]);
  }, 60_000);

  it('a refunded order is closed too', async () => {
    const orderId = await placeOrder();
    expect((await create(orderId, 'cod')).status).toBe(200);
    await money(orderId, 'codMarkPaid', { orderIds: [orderId] }); // the cash was collected
    expect(await money(orderId, 'refundBook', { orderId })).toMatchObject({ status: 'refunded' });
    expect(await refusal(await create(orderId, 'paymob'))).toBe('ORDER_NOT_PAYABLE');
    expect(await rows(storeId, 'Payment', { orderId })).toHaveLength(1); // only the cash row from before
  }, 60_000);

  it('a paid order answers ORDER_ALREADY_PAID, and writes no second payment', async () => {
    const orderId = await placeOrder();
    expect((await create(orderId, 'cod')).status).toBe(200);
    await money(orderId, 'codMarkPaid', { orderIds: [orderId] });
    expect(await refusal(await create(orderId, 'paymob'))).toBe('ORDER_ALREADY_PAID');
    expect(await rows(storeId, 'Payment', { orderId })).toHaveLength(1);
  }, 60_000);

  it('the open order still gets its payment (the guard is not a blanket refusal)', async () => {
    const orderId = await placeOrder();
    const res = await create(orderId, 'cod');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await rows(storeId, 'Payment', { orderId })).toHaveLength(1);
  }, 60_000);
});
