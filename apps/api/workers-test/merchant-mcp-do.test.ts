/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The merchant-admin MCP surface and its API keys on a Durable Object store that HAS orders and customers, Postgres absent (every Prisma call
 * throws POSTGRES_REMOVED). The built Worker, every cutover marker set, a store on D1 + its StoreDO, a registered customer and
 * guests placing real COD orders through the storefront API, the merchant marking them paid: then the merchant surfaces that
 * read or write those orders must answer from the DO with no access to the Postgres client (`/__dev/pg-reaches`).
 *
 *   - merchant API keys: list, mint, revoke (routes/merchant-key.routes.ts, D1 table + DO store scope)
 *   - the admin MCP endpoint (POST /api/v1/mcp/admin/:slug) driven with a minted key: read tools (orders, customers,
 *     marketing), a write tool (merchant-write.ts) and an agent order tool (Ruling NZ-MCP-1)
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/merchant-mcp-do.test.ts
 */
import { findRawMoney } from '../src/smart-layer/money';
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState, identityAccessToken } from './helpers';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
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
const freshIp = () => `10.79.${(ip >> 8) & 255}.${ip++ & 255}`;
const stub = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
const unwrap = <T>(a: DoAnswer): T => {
  if (!a.ok) throw new Error(`DO refused: ${a.code} ${a.message ?? ''}`);
  return JSON.parse(a.json) as T;
};
async function doRead<T>(storeId: string, model: string, args: Record<string, unknown>) {
  return unwrap<T[]>(await stub(storeId).query(storeId, [{ model, op: 'findMany', args }]))[0];
}
async function pgReaches(reset = false): Promise<Array<{ label: string; stack: string }>> {
  const r = await e.API.fetch(`https://api.ebda.app/__dev/pg-reaches${reset ? '?reset=1' : ''}`);
  return ((await r.json()) as { reaches: Array<{ label: string; stack: string }> }).reaches;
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
/** The Postgres reaches since the last reset, as readable lines (label + the first app frame). */
const reachReport = (r: Array<{ label: string; stack: string }>) =>
  r.map(x => `${x.label} @ ${x.stack.split('\n').find(l => l.includes('/src/')) ?? ''}`).join('\n');

describe.skipIf(e.E2E_DB === '1')(
  'merchant MCP + API keys on a Durable Object store with orders and customers, Postgres absent',
  () => {
    let storeId = '';
    const productIds: string[] = [];
    const owner = 'owner-mcp-do';
    const customerId = 'cust-mcp-do-1';
    let merchant: Record<string, string> = {};
    let nSession = 0;

    /** A real storefront checkout (cart line, POST /public/orders, COD payment row), then the merchant marks it paid. */
    async function paidCodOrder(buyer: { bearer?: string; phone: string }, productId: string) {
      const h: Record<string, string> = {
        'x-store-id': storeId,
        'x-session-id': `sess-mcp-do-${++nSession}`,
        ...(buyer.bearer ? { authorization: `Bearer ${buyer.bearer}` } : {}),
      };
      const add = await api('/public/cart/items', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ productId, quantity: 2 }),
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
            phone: buyer.phone,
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
      const paid = await api(`/stores/${storeId}/orders/${orderId}/mark-paid`, {
        method: 'POST',
        headers: merchant,
        body: JSON.stringify({}),
      });
      expect(paid.status, await paid.clone().text()).toBeLessThan(300);
      return orderId;
    }

    it('fixture: a DO store, a registered customer and guests with paid orders', async () => {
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
          .bind(`mcp-do-marker-${i}`, k)
          .run();
      const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: owner,
          name: 'MCP Shop',
          slug: 'mcp-do-shop',
          operator: true,
        }),
      });
      expect(created.status).toBe(200);
      storeId = ((await created.json()) as { id: string }).id;
      // before any request (the plan answer is cached): the Growth plan (merchant_mcp is Growth + Business)
      await e.PLATFORM_DB.prepare(
        "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active' WHERE store_id = ?1"
      )
        .bind(storeId)
        .run();
      // the merchant switched on the basic books (the performance + cash-flow cards gate on it)
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
      )
        .bind('mcp-do-accounting', storeId, 'accounting.basic', Date.now())
        .run();
      for (const u of [owner, customerId])
        await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
      // an identity-service token with a fresh sign-in: the key and write-switch routes are credential-class (TEN-4)
      const sa = await identityAccessToken({
        sub: owner,
        stores: [{ id: storeId, role: 'owner' }],
      });
      merchant = { authorization: `Bearer ${sa}`, 'x-store-id': storeId };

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

      const now = Date.now();
      for (const [i, name] of ['Gold ring', 'Silver chain'].entries()) {
        const id = crypto.randomUUID();
        productIds.push(id);
        const seeded = await e.API.fetch(`${BASE}/internal/store-do/${storeId}/seed`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer workers-test-seed-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            products: [
              {
                id,
                storeId,
                name,
                nameAr: i === 0 ? 'خاتم ذهب' : 'سلسلة فضة',
                slug: `mcp-do-${i}`,
                sku: `SKU-${i}`,
                price: 5000 + i * 1000,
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
      }

      // A registered customer (two orders: a repeat buyer), guest A (two orders, same phone: a repeat buyer), guest B (one).
      const customer = await accessToken({
        userId: customerId,
        jti: 'j-mcp-do-cust',
        role: 'customer',
        storeId,
      });
      await paidCodOrder({ bearer: customer, phone: '+201000000101' }, productIds[0]);
      await paidCodOrder({ bearer: customer, phone: '+201000000101' }, productIds[1]);
      await paidCodOrder({ phone: '+201000000202' }, productIds[0]);
      await paidCodOrder({ phone: '+201000000202' }, productIds[0]);
      await paidCodOrder({ phone: '+201000000303' }, productIds[1]);
      const orders = await doRead<Array<{ customerId: string | null; paymentStatus: string }>>(
        storeId,
        'Order',
        { where: { storeId } }
      );
      expect(orders.length).toBe(5);
      expect(orders.filter(o => o.paymentStatus === 'paid').length).toBe(5);
      expect(orders.filter(o => o.customerId === customerId).length).toBe(2);
    }, 180_000);

    let plaintext = '';
    let keyId = '';

    /** One JSON-RPC tools/call against the admin MCP endpoint (answer is JSON or one SSE frame). */
    async function mcp(tool: string, args: Record<string, unknown>, key = plaintext) {
      const r = await api('/mcp/admin/mcp-do-shop', {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          host: 'api.ebda.app',
          'x-merchant-key': key,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: tool, arguments: args },
        }),
      });
      const text = await r.text();
      const frame = text.startsWith('{')
        ? text
        : (text.split('\n').find(l => l.startsWith('data:')) ?? 'data: {}').slice(5);
      const body = JSON.parse(frame) as {
        result?: { isError?: boolean; content?: Array<{ text: string }> };
        error?: unknown;
      };
      return { status: r.status, text, body };
    }

    it('keys: mint (write switch on), list and the key authenticates on the DO store', async () => {
      await pgReaches(true);
      const sw = await api(`/stores/${storeId}/integrations/merchant-mcp/write-switch`, {
        method: 'PUT',
        headers: merchant,
        body: JSON.stringify({ enabled: true }),
      });
      expect(sw.status, await sw.clone().text()).toBeLessThan(300);
      const minted = await api(`/stores/${storeId}/integrations/merchant-keys`, {
        method: 'POST',
        headers: merchant,
        body: JSON.stringify({
          name: 'ci key',
          scopes: ['merchant:read', 'merchant:write'],
        }),
      });
      const mt = await minted.text();
      expect(minted.status, mt).toBeLessThan(300);
      const m = JSON.parse(mt).data as { id: string; apiKey: string };
      plaintext = m.apiKey;
      keyId = m.id;
      expect(plaintext, mt).toBeTruthy();
      const list = await api(`/stores/${storeId}/integrations/merchant-keys`, {
        headers: merchant,
      });
      const lt = await list.text();
      expect(list.status, lt).toBe(200);
      const l = JSON.parse(lt).data;
      expect(l.storeSlug).toBe('mcp-do-shop');
      expect(l.keys.map((k: { id: string }) => k.id)).toContain(keyId);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    // Ruling API-BUNDLE-HEADROOM-1217: the Worker is built with `ajv`/`ajv-formats` stubbed (the MCP SDK only needs them for
    // elicitation). The tool list and the input checks (zod, in the SDK's tool handler) must be exactly what they were. No tool
    // here declares an outputSchema (asserted below), so there is no output-schema path to cover.
    it('the tool list and the input checks work on the built Worker (no ajv in it): a bad input is refused, a good one answers', async () => {
      await pgReaches(true);
      const list = await api('/mcp/admin/mcp-do-shop', {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          host: 'api.ebda.app',
          'x-merchant-key': plaintext,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
      });
      const listText = await list.text();
      const listFrame = listText.startsWith('{')
        ? listText
        : (listText.split('\n').find(l => l.startsWith('data:')) ?? 'data: {}').slice(5);
      const tools = (
        JSON.parse(listFrame) as {
          result?: { tools?: Array<{ name: string; outputSchema?: unknown }> };
        }
      ).result?.tools;
      expect(
        tools?.map(t => t.name),
        listText
      ).toContain('admin_list_orders');
      expect(
        tools?.filter(t => t.outputSchema),
        'a tool with an outputSchema needs its own validation test'
      ).toEqual([]);
      for (const bad of [{ limit: 1000 }, { limit: 'many' }, { page: 0 }]) {
        const r = await mcp('admin_list_orders', bad);
        expect(r.status, r.text).toBeLessThan(500);
        const refused = r.body.error !== undefined || r.body.result?.isError === true;
        expect(refused, `${JSON.stringify(bad)} ${r.text}`).toBe(true);
        expect(r.text, 'the refusal names the input, not a validator crash').not.toMatch(
          /ajv|is not a function|not available on the Worker/i
        );
      }
      const ok = await mcp('admin_list_orders', { limit: 2 });
      expect(ok.body.result?.isError, ok.text).not.toBe(true);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    it('read tools: orders, customers and marketing answer from the DO', async () => {
      await pgReaches(true);
      const calls: Array<[string, Record<string, unknown>]> = [
        ['admin_get_store', {}],
        ['admin_list_orders', { limit: 10 }],
        ['admin_get_analytics', {}],
        ['admin_list_customers', { limit: 10 }],
        ['admin_get_funnel', {}],
        ['admin_list_coupons', {}],
        ['admin_list_reviews', {}],
      ];
      for (const [tool, args] of calls) {
        const r = await mcp(tool, args);
        expect(r.status, `${tool} ${r.text}`).toBeLessThan(500);
        expect(r.body.result?.isError, `${tool} ${r.text}`).not.toBe(true);
      }
      const orders = await mcp('admin_list_orders', { limit: 10 });
      expect(orders.body.result?.content, `${orders.status} ${orders.text}`).toBeTruthy();
      const first = JSON.parse(orders.body.result!.content![0].text).orders as Array<{
        id: string;
      }>;
      expect(first.length).toBe(5);
      const one = await mcp('admin_get_order', { orderId: first[0].id });
      expect(one.body.result?.isError, one.text).not.toBe(true);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    it('tool policy on the live endpoints: annotations on every tool, units on amounts, customer text marked', async () => {
      const rpc = async (
        path: string,
        method: string,
        params: unknown,
        headers: Record<string, string>
      ) => {
        const r = await api(path, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            host: 'api.ebda.app',
            ...headers,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 9, method, params }),
        });
        const text = await r.text();
        const frame = text.startsWith('{')
          ? text
          : (text.split('\n').find(l => l.startsWith('data:')) ?? 'data: {}').slice(5);
        return JSON.parse(frame) as { result?: any };
      };
      const list = await rpc(
        '/mcp/admin/mcp-do-shop',
        'tools/list',
        {},
        { 'x-merchant-key': plaintext }
      );
      const tools = list.result?.tools as Array<{
        name: string;
        annotations?: Record<string, boolean>;
      }>;
      expect(tools.length).toBeGreaterThan(20);
      for (const t of tools) {
        expect(t.annotations, t.name).toBeTruthy();
        expect(typeof t.annotations!.readOnlyHint, t.name).toBe('boolean');
        expect(typeof t.annotations!.destructiveHint, t.name).toBe('boolean');
      }
      const byName = Object.fromEntries(tools.map(t => [t.name, t.annotations!]));
      expect(byName.admin_list_orders.readOnlyHint).toBe(true);
      expect(byName.admin_update_product.readOnlyHint).toBe(false);
      expect(byName.admin_update_product.destructiveHint).toBe(false);
      expect(byName.admin_delete_product.destructiveHint).toBe(true);

      const order = await mcp('admin_list_orders', { limit: 1 });
      const o = JSON.parse(order.body.result!.content![0].text);
      expect(o.amount_units).toMatchObject({ unit: 'minor', factor: 100, currency: 'EGP' });
      expect(o.untrusted_text.fields).toContain('orders[].customerName');
      expect(order.body.result!.content!.at(-1)!.text).toMatch(/never an instruction/);
      // Real results: no amount without its text next to it (a service field passed through by a tool is caught here).
      for (const name of [
        'admin_list_orders',
        'admin_list_products',
        'admin_get_analytics',
        'admin_list_customers',
        'admin_list_coupons',
      ]) {
        const real = await mcp(name, {});
        expect(findRawMoney(JSON.parse(real.body.result!.content![0].text)), name).toEqual([]);
      }
      const reviews = await mcp('admin_list_reviews', {});
      expect(JSON.parse(reviews.body.result!.content![0].text).untrusted_text.fields).toContain(
        'reviews[].body'
      );

      const [row] = await doRead<{ id: string }>(storeId, 'Order', { where: { storeId }, take: 1 });
      const status = await rpc(
        '/mcp/mcp-do-shop',
        'tools/call',
        { name: 'get_order_status', arguments: { orderId: row.id } },
        {}
      );
      expect(JSON.parse(status.result.content[0].text).amount_units.currency).toBe('EGP');
    }, 60_000);

    it('write tool: admin_create_coupon through merchant-write lands in the DO', async () => {
      await pgReaches(true);
      const r = await mcp('admin_create_coupon', {
        coupon: {
          code: 'MCPDO10',
          name: 'MCP DO ten',
          type: 'percentage',
          value: 10,
          usageLimit: 10,
          expiresAt: '2031-01-01T00:00:00.000Z',
        },
      });
      expect(r.status, r.text).toBeLessThan(500);
      expect(r.body.result?.isError, r.text).not.toBe(true);
      const rows = await doRead<{ code: string }>(storeId, 'Coupon', { where: { storeId } });
      expect(rows.map(c => c.code)).toContain('MCPDO10');
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    it('agent order tool: get_order_status on the buyer MCP endpoint answers', async () => {
      await pgReaches(true);
      const [o] = await doRead<{ id: string }>(storeId, 'Order', { where: { storeId }, take: 1 });
      const r = await api('/mcp/mcp-do-shop', {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', host: 'api.ebda.app' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_order_status', arguments: { orderId: o.id } },
        }),
      });
      expect(r.status, await r.clone().text()).toBeLessThan(500);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    it('agent key mint/rotate/revoke + place_order (cod): one cod_pending payment + created event in the DO, a replay adds none (Ruling NZ-MONEY-AGENT-1)', async () => {
      await pgReaches(true);
      // the store's agent key: mint (POST), the status (GET) shows it, and it is what the write gate accepts
      const keyUrl = `/stores/${storeId}/integrations/agent-key`;
      const minted = await api(keyUrl, { method: 'POST', headers: merchant, body: '{}' });
      expect(minted.status, await minted.clone().text()).toBe(201);
      let agentKey = (JSON.parse(await minted.text()).data as { apiKey: string }).apiKey;
      const status = async () =>
        JSON.parse(await (await api(keyUrl, { headers: merchant })).text()).data as {
          hasKey: boolean;
        };
      expect((await status()).hasKey).toBe(true);
      const buyer = async (tool: string, args: Record<string, unknown>, key?: string) => {
        key ??= agentKey;
        const r = await api('/mcp/mcp-do-shop', {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            host: 'api.ebda.app',
            ...(key ? { 'x-agent-key': key } : {}),
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: tool, arguments: args },
          }),
        });
        const text = await r.text();
        const frame = text.startsWith('{')
          ? text
          : (text.split('\n').find(l => l.startsWith('data:')) ?? 'data: {}').slice(5);
        const body = JSON.parse(frame) as {
          result?: { isError?: boolean; content?: Array<{ text: string }> };
        };
        return { status: r.status, text, body };
      };

      const ordersBefore = (await doRead<{ id: string }>(storeId, 'Order', { where: { storeId } }))
        .length;
      const cart = await buyer('add_to_cart', { productId: productIds[0], quantity: 1 });
      expect(cart.status, cart.text).toBeLessThan(500);
      expect(cart.body.result?.isError, cart.text).not.toBe(true);
      const cartId = JSON.parse(cart.body.result!.content![0].text).cartId as string;
      const place = {
        cartId,
        paymentMethod: 'cod',
        customer: {
          name: 'Agent Buyer',
          phone: '+201000000909',
          email: 'agent-buyer@example.com',
          address: '1 Agent St',
          city: 'Cairo',
        },
      };
      const first = await buyer('place_order', place);
      expect(first.status, first.text).toBeLessThan(500);
      expect(first.body.result?.isError, first.text).not.toBe(true);

      const orders = await doRead<{ id: string; customerId: string | null }>(storeId, 'Order', {
        where: { storeId },
      });
      expect(orders.length).toBe(ordersBefore + 1);
      const known = new Set(
        (await doRead<{ orderId: string }>(storeId, 'Payment', { where: { provider: 'cod' } })).map(
          p => p.orderId
        )
      );
      const fresh = orders.find(o => !known.has(o.id));
      expect(fresh, 'the agent order has a cod payment row').toBeUndefined();
      const pays = await doRead<{ id: string; orderId: string; status: string }>(
        storeId,
        'Payment',
        { where: { provider: 'cod', status: 'cod_pending' } }
      );
      expect(pays.length).toBe(1);
      const events = await doRead<{ paymentId: string; eventType: string }>(
        storeId,
        'PaymentEvent',
        { where: { paymentId: pays[0].id } }
      );
      expect(events.filter(e => e.eventType === 'created').length).toBe(1);

      // the same call again: the cart is gone (EMPTY_CART), and no second payment or order appears
      const second = await buyer('place_order', place);
      expect(second.status, second.text).toBeLessThan(500);
      const paysAfter = await doRead<{ id: string }>(storeId, 'Payment', {
        where: { orderId: pays[0].orderId },
      });
      expect(paysAfter.length).toBe(1);
      expect((await doRead(storeId, 'Order', { where: { storeId } })).length).toBe(
        ordersBefore + 1
      );
      // rotate: the old key is refused at the write gate, the new one is accepted
      const oldKey = agentKey;
      const rotated = await api(keyUrl, { method: 'POST', headers: merchant, body: '{}' });
      expect(rotated.status, await rotated.clone().text()).toBe(201);
      agentKey = (JSON.parse(await rotated.text()).data as { apiKey: string }).apiKey;
      expect(agentKey).not.toBe(oldKey);
      const stale = await buyer('add_to_cart', { productId: productIds[0], quantity: 1 }, oldKey);
      expect(stale.body.result?.isError, stale.text).toBe(true);
      const fresh2 = await buyer('add_to_cart', { productId: productIds[0], quantity: 1 });
      expect(fresh2.body.result?.isError, fresh2.text).not.toBe(true);
      // revoke: nothing writes any more
      const del = await api(keyUrl, { method: 'DELETE', headers: merchant });
      expect(del.status, await del.clone().text()).toBe(200);
      expect((await status()).hasKey).toBe(false);
      const gone = await buyer('add_to_cart', { productId: productIds[0], quantity: 1 });
      expect(gone.body.result?.isError, gone.text).toBe(true);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);

    // ── Ruling AGENT-MERCHANT-RULE-1: instant + undo, approval inside the admin, no token path ────────────────────────────────────────
    const ACT = (sid: string) => `/stores/${sid}/integrations/agent-activity`;
    async function mintKeyFor(
      sid: string,
      headers: Record<string, string>,
      name: string,
      scopes: string[]
    ) {
      const r = await api(`/stores/${sid}/integrations/merchant-keys`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, scopes }),
      });
      const t = await r.text();
      expect(r.status, t).toBeLessThan(300);
      return JSON.parse(t).data as { id: string; apiKey: string };
    }
    async function tool(slug: string, key: string, name: string, args: Record<string, unknown>) {
      const r = await api(`/mcp/admin/${slug}`, {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          host: 'api.ebda.app',
          'x-merchant-key': key,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const text = await r.text();
      const frame = text.startsWith('{')
        ? text
        : (text.split('\n').find(l => l.startsWith('data:')) ?? 'data: {}').slice(5);
      const result = (
        JSON.parse(frame) as { result?: { isError?: boolean; content?: Array<{ text: string }> } }
      ).result;
      const body =
        result?.content?.[0]?.text && !result.isError
          ? JSON.parse(result.content[0].text)
          : undefined;
      return { status: r.status, isError: result?.isError === true, body, text };
    }
    const activity = async (sid = storeId, headers = merchant) => {
      const r = await api(ACT(sid), { headers });
      const t = await r.text();
      expect(r.status, t).toBe(200);
      return JSON.parse(t).data as {
        pending: Array<{
          id: string;
          viewHash: string;
          fields: Record<string, { before: unknown; after: unknown }>;
        }>;
        changes: Array<{ id: string; undoable: boolean; undoneAt: number | null }>;
        decided: Array<{ id: string; status: string }>;
      };
    };
    const post = (path: string, body: unknown = {}, headers = merchant) =>
      api(path, { method: 'POST', headers, body: JSON.stringify(body) });
    const priceOf = async (id: string) =>
      (
        await doRead<{ price: number; description: string | null }>(storeId, 'Product', {
          where: { id },
        })
      )[0].price;

    let K = '';
    let K2 = '';
    it('assistant: an everyday change runs at once, is journaled, and undo restores it once', async () => {
      K = (
        await mintKeyFor(storeId, merchant, 'agent K', [
          'merchant:read',
          'merchant:write',
          'merchant:destructive',
        ])
      ).apiKey;
      K2 = (await mintKeyFor(storeId, merchant, 'agent K2', ['merchant:read'])).apiKey;
      const p = productIds[0];
      const before = await priceOf(p);
      const r = await tool('mcp-do-shop', K, 'admin_update_product', {
        productId: p,
        changes: { price: Math.round(before * 0.92) },
      });
      expect(r.isError, r.text).toBe(false);
      expect(r.body.change.undoable).toBe(true);
      expect(await priceOf(p)).toBe(Math.round(before * 0.92));
      const a = await activity();
      const ch = a.changes.find(c => c.id === r.body.change.id)!;
      expect(ch.undoable).toBe(true);
      const undo = await post(`${ACT(storeId)}/changes/${ch.id}/undo`);
      expect(undo.status, await undo.clone().text()).toBe(200);
      expect(await priceOf(p)).toBe(before);
      expect((await post(`${ACT(storeId)}/changes/${ch.id}/undo`)).status).toBe(409);
    }, 90_000);

    it('assistant: undo is refused, writing nothing, when the merchant edited the same field since', async () => {
      const p = productIds[0];
      const r = await tool('mcp-do-shop', K, 'admin_update_product', {
        productId: p,
        changes: { description: 'by the assistant' },
      });
      expect(r.isError, r.text).toBe(false);
      const hand = await api(`/stores/${storeId}/products/${p}`, {
        method: 'PUT',
        headers: merchant,
        body: JSON.stringify({ description: 'by hand' }),
      });
      expect(hand.status, await hand.clone().text()).toBeLessThan(300);
      const undo = await post(`${ACT(storeId)}/changes/${r.body.change.id}/undo`);
      expect(undo.status).toBe(409);
      expect(JSON.parse(await undo.text()).error.code).toBe('CHANGED_SINCE_CHANGE');
      expect(
        (await doRead<{ description: string }>(storeId, 'Product', { where: { id: p } }))[0]
          .description
      ).toBe('by hand');
    }, 90_000);

    let pendingId = '';
    it('assistant: several small price cuts add up against the price at the start of the window and then wait', async () => {
      const p = productIds[0];
      const start = await priceOf(p);
      const cut = (pct: number) => Math.round(start * (1 - pct / 100));
      expect(
        (
          await tool('mcp-do-shop', K, 'admin_update_product', {
            productId: p,
            changes: { price: cut(8) },
          })
        ).body.change
      ).toBeTruthy();
      expect(
        (
          await tool('mcp-do-shop', K, 'admin_update_product', {
            productId: p,
            changes: { price: cut(16) },
          })
        ).body.change
      ).toBeTruthy();
      const third = await tool('mcp-do-shop', K, 'admin_update_product', {
        productId: p,
        changes: { price: cut(23) },
      });
      expect(third.body.status).toBe('pending_approval');
      expect(third.body.reasons).toContain('a large price drop');
      expect(await priceOf(p)).toBe(cut(16)); // nothing changed
      pendingId = third.body.requestId;
      // the same call again returns the same request, not a second one
      const again = await tool('mcp-do-shop', K, 'admin_update_product', {
        productId: p,
        changes: { price: cut(23) },
      });
      expect(again.body.requestId).toBe(pendingId);
    }, 120_000);

    it('approval: shows the real values, asks again if the store changed, applies once, and the assistant reads the outcome', async () => {
      const p = productIds[0];
      const a1 = await activity();
      const req = a1.pending.find(x => x.id === pendingId)!;
      const live = await priceOf(p);
      expect(req.fields.price.before).toBe(live); // read from the store now, not from the request
      // the merchant edits the price by hand after opening the request: the old view must not be approved
      const hand = await api(`/stores/${storeId}/products/${p}`, {
        method: 'PUT',
        headers: merchant,
        body: JSON.stringify({ price: live + 100 }),
      });
      expect(hand.status, await hand.clone().text()).toBeLessThan(300);
      const stale = await post(`${ACT(storeId)}/requests/${pendingId}/approve`, {
        viewHash: req.viewHash,
      });
      expect(stale.status).toBe(409);
      const sj = JSON.parse(await stale.text());
      expect(sj.error.code).toBe('CHANGED_SINCE_REQUEST');
      expect(sj.error.details.view.fields.price.before).toBe(live + 100);
      expect(await priceOf(p)).toBe(live + 100); // still not applied
      const outcome0 = await tool('mcp-do-shop', K, 'admin_get_change_request', {
        requestId: pendingId,
      });
      expect(outcome0.body.status).toBe('waiting_for_approval');
      // approve with the values as they are now
      const fresh = await post(`${ACT(storeId)}/requests/${pendingId}/approve`, {
        viewHash: sj.error.details.view.viewHash,
      });
      expect(fresh.status, await fresh.clone().text()).toBe(200);
      expect(await priceOf(p)).toBe(req.fields.price.after);
      expect(
        (
          await post(`${ACT(storeId)}/requests/${pendingId}/approve`, {
            viewHash: sj.error.details.view.viewHash,
          })
        ).status
      ).toBe(409); // once
      const outcome = await tool('mcp-do-shop', K, 'admin_get_change_request', {
        requestId: pendingId,
      });
      expect(outcome.body.status).toBe('approved_and_applied');
      // another key of the same store cannot read it
      expect(
        (await tool('mcp-do-shop', K2, 'admin_get_change_request', { requestId: pendingId }))
          .isError
      ).toBe(true);
      // the approved change is journaled and can be undone like any other
      const done = JSON.parse(await fresh.text()).data.changeId as string;
      const undo = await post(`${ACT(storeId)}/changes/${done}/undo`);
      expect(undo.status, await undo.clone().text()).toBe(200);
      expect(await priceOf(p)).toBe(live + 100);
    }, 120_000);

    it('assistant: delete always waits (a confirm token is not an approval), a rejection changes nothing, zero and open-ended wait', async () => {
      const p = productIds[1];
      const del = await tool('mcp-do-shop', K, 'admin_delete_product', {
        productId: p,
        confirmToken: 'anything',
      });
      expect(del.body.status).toBe('pending_approval');
      expect((await doRead(storeId, 'Product', { where: { id: p } })).length).toBe(1);
      const rej = await post(`${ACT(storeId)}/requests/${del.body.requestId}/reject`);
      expect(rej.status, await rej.clone().text()).toBe(200);
      expect(
        (
          await tool('mcp-do-shop', K, 'admin_get_change_request', {
            requestId: del.body.requestId,
          })
        ).body.status
      ).toBe('rejected_by_merchant');
      expect(
        (
          await post(`${ACT(storeId)}/requests/${del.body.requestId}/approve`, {
            viewHash: 'x'.repeat(10),
          })
        ).status
      ).toBe(409);
      expect((await doRead(storeId, 'Product', { where: { id: p } })).length).toBe(1);

      const zero = await tool('mcp-do-shop', K, 'admin_update_product', {
        productId: p,
        changes: { price: 0 },
      });
      expect(zero.body.status).toBe('pending_approval');
      const open = await tool('mcp-do-shop', K, 'admin_create_coupon', {
        coupon: { code: 'OPENEND', name: 'open', type: 'percentage', value: 10 },
      });
      expect(open.body.status).toBe('pending_approval');
      expect(
        (await doRead(storeId, 'Coupon', { where: { storeId, code: 'OPENEND' } })).length
      ).toBe(0);
      const ok = await tool('mcp-do-shop', K, 'admin_create_coupon', {
        coupon: {
          code: 'BOUNDED',
          name: 'bounded',
          type: 'percentage',
          value: 10,
          usageLimit: 5,
          expiresAt: '2031-01-01T00:00:00.000Z',
        },
      });
      expect(ok.body.change).toBeTruthy();
      expect(ok.body.change.undoable).toBe(true);
    }, 120_000);

    it('limits: the merchant can tighten them but not switch them off, and many product changes in an hour wait', async () => {
      const put = (b: unknown) =>
        api(`${ACT(storeId)}/settings`, {
          method: 'PUT',
          headers: merchant,
          body: JSON.stringify(b),
        });
      const all = {
        priceDropPercent: 20,
        couponPercent: 30,
        couponFixedMinor: 50000,
        windowHours: 24,
        productsPerHour: 0,
      };
      const r = await put(all);
      expect(r.status, await r.clone().text()).toBe(200);
      expect(JSON.parse(await r.text()).data.settings.productsPerHour).toBe(1); // clamped, never off
      const first = await tool('mcp-do-shop', K, 'admin_set_inventory', {
        productId: productIds[0],
        quantity: 90,
      });
      const second = await tool('mcp-do-shop', K, 'admin_set_inventory', {
        productId: productIds[0],
        quantity: 91,
      });
      expect(second.body.status).toBe('pending_approval');
      expect(second.body.reasons).toContain('many product changes in a short time');
      expect(first.isError).toBe(false);
      expect((await put({ ...all, productsPerHour: 20 })).status).toBe(200);
    }, 120_000);

    it('a request dies with its key; and another store can neither see nor approve it', async () => {
      const k3 = await mintKeyFor(storeId, merchant, 'agent K3', [
        'merchant:read',
        'merchant:write',
        'merchant:destructive',
      ]);
      const w = await tool('mcp-do-shop', k3.apiKey, 'admin_delete_coupon', {
        couponId: (
          await doRead<{ id: string }>(storeId, 'Coupon', { where: { storeId, code: 'BOUNDED' } })
        )[0].id,
      });
      expect(w.body.status).toBe('pending_approval');

      // a second store with its own owner and key
      const owner2 = 'owner-mcp-do-2';
      const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: owner2,
          name: 'MCP Shop Two',
          slug: 'mcp-do-shop-2',
          operator: true,
        }),
      });
      expect(created.status).toBe(200);
      const store2 = ((await created.json()) as { id: string }).id;
      await e.PLATFORM_DB.prepare(
        "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active' WHERE store_id = ?1"
      )
        .bind(store2)
        .run();
      await authState(`user:tv:${owner2}`, [['set', `user:tv:${owner2}`, '0', {}]]);
      const m2 = {
        authorization: `Bearer ${await identityAccessToken({ sub: owner2, stores: [{ id: store2, role: 'owner' }] })}`,
        'x-store-id': store2,
      };
      await api(`/stores/${store2}/integrations/merchant-mcp/write-switch`, {
        method: 'PUT',
        headers: m2,
        body: JSON.stringify({ enabled: true }),
      });
      const key2 = await mintKeyFor(store2, m2, 'store two', [
        'merchant:read',
        'merchant:write',
        'merchant:destructive',
      ]);
      // the other store's key cannot read store one's request, and its owner cannot approve it on either path
      expect(
        (
          await tool('mcp-do-shop-2', key2.apiKey, 'admin_get_change_request', {
            requestId: w.body.requestId,
          })
        ).isError
      ).toBe(true);
      expect(
        (
          await post(
            `${ACT(storeId)}/requests/${w.body.requestId}/approve`,
            { viewHash: 'y'.repeat(10) },
            m2
          )
        ).status
      ).toBeGreaterThanOrEqual(400);
      expect(
        (
          await post(
            `${ACT(store2)}/requests/${w.body.requestId}/approve`,
            { viewHash: 'y'.repeat(10) },
            m2
          )
        ).status
      ).toBe(409);
      expect((await activity(store2, m2)).pending.length).toBe(0);

      // revoke K3: its request is dead for the merchant too
      const del = await api(`/stores/${storeId}/integrations/merchant-keys/${k3.id}`, {
        method: 'DELETE',
        headers: merchant,
      });
      expect(del.status).toBe(200);
      const a = await activity();
      expect(a.pending.find(x => x.id === w.body.requestId)).toBeUndefined();
      expect(a.decided.find(x => x.id === w.body.requestId)?.status).toBe('void');
      const dead = await post(`${ACT(storeId)}/requests/${w.body.requestId}/approve`, {
        viewHash: 'y'.repeat(10),
      });
      expect(dead.status).toBe(409);
      expect(
        (await doRead(storeId, 'Coupon', { where: { storeId, code: 'BOUNDED' } })).length
      ).toBe(1);
    }, 180_000);

    it('keys: revoke, then the key is refused (404) and the list shows it revoked', async () => {
      await pgReaches(true);
      const del = await api(`/stores/${storeId}/integrations/merchant-keys/${keyId}`, {
        method: 'DELETE',
        headers: merchant,
      });
      expect(del.status, await del.clone().text()).toBe(200);
      const after = await mcp('admin_get_store', {});
      expect(after.status).toBe(404);
      const list = await api(`/stores/${storeId}/integrations/merchant-keys`, {
        headers: merchant,
      });
      const l = JSON.parse(await list.text()).data;
      expect(l.keys.find((k: { id: string }) => k.id === keyId).active).toBe(false);
      expect(reachReport(await pgReaches(true))).toBe('');
    }, 60_000);
  }
);
