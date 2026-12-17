import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { runInStoreScope } from '@ebda/database';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

/**
 * Bosta, part two, on workerd with a REAL StoreDO (SQLite). The courier adapter is a fake (no call to a real courier, no key);
 * the service, the DO rows and the money are real.
 *
 *  - A: "the courier collects the cash" on an unpaid order with no cash row (a phone order): one cash row, amount worked out by the
 *    server, then the booking works unchanged.
 *  - B: the default pickup location of the courier account.
 *  - C: tracking history and return states.
 *
 * Red proofs (recorded in the PR): every A test is red on main (the service does not exist; a phone order stays refused).
 */
const h = vi.hoisted(() => {
  const adapter = {
    name: 'Bosta',
    code: 'bosta',
    capabilities: {
      quote: false,
      label: true,
      webhooks: true,
      polling: false,
      cod: true,
      pickup: 'request',
      pickupWindow: 'none',
      pickupCancel: true,
    },
    createShipment: vi.fn(),
    lookupByReference: vi.fn(),
    cancelShipment: vi.fn(),
    trackShipment: vi.fn(),
    places: vi.fn(),
  };
  // a second connected courier that can look a reference up (the shop has Bosta and this one)
  const other = {
    ...adapter,
    name: 'ShipBlu',
    code: 'shipblu',
    createShipment: vi.fn(),
    lookupByReference: vi.fn(),
    cancelShipment: vi.fn(),
    trackShipment: vi.fn(),
    places: vi.fn(),
  };
  return { adapter, other };
});

vi.mock('../src/services/carriers/registry', async orig => {
  const real = await orig<typeof import('../src/services/carriers/registry')>();
  return {
    ...real,
    CARRIER_REGISTRY: { ...real.CARRIER_REGISTRY, bosta: h.adapter, shipblu: h.other },
  };
});
vi.mock('../src/services/carriers/carrier-connection.service', async orig => ({
  ...(await orig<typeof import('../src/services/carriers/carrier-connection.service')>()),
  assertCarrierEnableAllowed: () => undefined,
}));
vi.mock('../src/services/payment-providers/provider-gate', () => ({
  isProviderUsableForStore: async () => true,
}));
vi.mock('../src/services/provider-verification.service', () => ({
  recordProviderOperation: vi.fn(async () => undefined),
  reportConnectionCheck: vi.fn(async () => undefined),
}));
vi.mock('../src/lib/inngest/send-after-commit', () => ({
  sendEventAfterCommit: vi.fn(async () => undefined),
}));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => true },
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/onesignal.service', () => ({
  OneSignalService: { notifyAdminsOfShipmentFailure: vi.fn(async () => undefined) },
}));

const realRepo =
  await vi.importActual<typeof import('../src/lib/repo-factory')>('../src/lib/repo-factory');
const { inngest } = await import('../src/lib/inngest/client');
const { OrderService } = await import('../src/services/order.service');
const { shippingCarrierService } = await import('../src/services/shipping-carrier.service');
const { bookShipment } = await import('../src/lib/inngest/functions/shipment-create');
const { markCashOnDelivery } = await import('../src/services/order-cash-on-delivery');
const realBosta = await vi.importActual<typeof import('../src/services/carriers/bosta.carrier')>(
  '../src/services/carriers/bosta.carrier'
);

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };

const T0 = 1_700_000_000_000;
const A = '8a1c0000-0000-4000-8000-00000000000a';
const B = '8a1c0000-0000-4000-8000-00000000000b';
const stubOf = (s: string) => e.STORE_DO.get(e.STORE_DO.idFromName(s));
const sql = (s: string, q: string, ...args: unknown[]) =>
  runInDurableObject(stubOf(s), (_i, st) => void st.storage.sql.exec(q, ...args));

async function mkStore(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'do', 'active', ?5, ?5)"
  )
    .bind(id, 'Shop', `slug-${id}`, `owner-${id}`, T0)
    .run();
  await stubOf(id).seed({
    products: [],
    store: {
      id,
      slug: `slug-${id}`,
      name: 'Shop',
      currency: 'EGP',
      ownerId: `owner-${id}`,
      createdAt: T0,
      updatedAt: T0,
    },
  });
  await sql(
    id,
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 125000, 500, 'active')`,
    id
  );
}

const op = async (s: string, name: string, args: object) =>
  (await stubOf(s).moneyOp(s, name, encodeRpc(args))) as Answer;

let seq = 0;
/**
 * A placed order with chosen money, in piastres: total, wallet part, the order's payment state and the cash row (null = none).
 */
async function order(
  s: string,
  o: {
    total: number;
    wallet?: number;
    paid?: boolean;
    cod: number | null;
    status?: string;
    instapay?: boolean;
  }
) {
  const placed = await op(s, 'createOrder', {
    lines: [{ productId: 'p1', quantity: 1 }],
    shippingAddress: {
      firstName: 'Mona',
      lastName: 'Ali',
      phone: '01012345678',
      address1: '12 Street name here',
      governorate: 'Cairo',
      area: 'Maadi',
    },
    paymentMethod: 'cod',
    idempotencyKey: `k-${s}-${++seq}`,
  });
  if (!placed.ok) throw new Error(`seed order refused: ${placed.code}`);
  const { orderId } = decodeRpc<{ orderId: string }>(placed.json);
  await sql(
    s,
    `UPDATE orders SET total = ?, wallet_amount = ?, payment_status = ?, status = ? WHERE id = ?`,
    o.total,
    o.wallet ?? 0,
    o.paid ? 'paid' : 'unpaid',
    o.status ?? 'confirmed',
    orderId
  );
  await sql(s, `DELETE FROM payments WHERE order_id = ?`, orderId);
  if (o.cod !== null) {
    await sql(
      s,
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod_pending', ?, 'EGP', ?, ?)`,
      `pay-${orderId}`,
      orderId,
      o.cod,
      T0,
      T0
    );
  }
  if (o.instapay) {
    await sql(
      s,
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'instapay', 'pending', ?, 'EGP', ?, ?)`,
      `ip-${orderId}`,
      orderId,
      o.total,
      T0,
      T0
    );
  }
  return orderId;
}

const bostaRow = async (s: string, settings: Record<string, unknown> = {}, isDefault = true) => {
  const w = await realRepo.storeWriter(s);
  await w.shippingCarrierConfig.deleteMany({ where: { storeId: s } });
  await w.shippingCarrierConfig.create({
    data: {
      storeId: s,
      carrier: 'bosta',
      credentials: '',
      credentialHints: {},
      testMode: true,
      enabled: true,
      isDefault,
      settings,
    } as never,
  });
  await shippingCarrierService.invalidateCarrierConfigCache(s);
};
const shipmentOf = async (s: string, orderId: string) =>
  (await realRepo.storeWriter(s)).shipment.findFirst({ where: { orderId, storeId: s } });
const failedAttempt = async (s: string, orderId: string, cod: number) => {
  await (
    await realRepo.storeWriter(s)
  ).shipment.create({
    data: {
      storeId: s,
      orderId,
      carrier: 'bosta',
      status: 'creation_failed',
      error: 'timeout',
      codAmount: cod,
      createAttempts: 1,
      pickupAddress: {},
      deliveryAddress: {},
    } as never,
  });
};
const booked = { trackingNumber: 'T-1', carrierShipmentId: 'T-1' };
const book = (s: string, orderId: string, opts: Record<string, unknown> = {}) =>
  shippingCarrierService.createShipmentForOrder(s, orderId, 'bosta' as never, opts);

/** The shop's own switch for cash on delivery (the same row the checkout reads). */
async function cashSwitch(s: string, on: boolean) {
  const w = await realRepo.storeWriter(s);
  await w.paymentConfig.deleteMany({ where: { storeId: s, provider: 'cod' } });
  await w.paymentConfig.create({
    data: { storeId: s, provider: 'cod', isEnabled: on } as never,
  });
}

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await mkStore(A);
  await mkStore(B);
  for (const s of [A, B]) await cashSwitch(s, true);
});
beforeEach(async () => {
  for (const f of [...Object.values(h.adapter), ...Object.values(h.other)])
    if (typeof f === 'function' && 'mockReset' in f) f.mockReset();
  h.other.createShipment.mockResolvedValue({ trackingNumber: 'S-1', carrierShipmentId: 'S-1' });
  h.adapter.createShipment.mockResolvedValue(booked);
  vi.spyOn(inngest, 'send').mockImplementation((async () => ({ ids: [] })) as never);
  await bostaRow(A);
});

const cashRows = async (s: string, orderId: string) =>
  (await realRepo.storeWriter(s)).payment.findMany({ where: { orderId, provider: 'cod' } });
const addPayment = (
  s: string,
  orderId: string,
  provider: string,
  status: string,
  amount: number,
  withLink = false
) =>
  sql(
    s,
    `INSERT INTO payments (id, order_id, provider, status, amount, currency, payment_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'EGP', ?, ?, ?)`,
    `x-${provider}-${status}-${orderId}`,
    orderId,
    provider,
    status,
    amount,
    withLink ? 'https://pay.example/x' : null,
    T0,
    T0
  );

describe('A: the courier collects the cash (a phone order)', () => {
  it('a phone order is refused; after the merchant says it, the booking collects total minus wallet', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: null });
    await expect(book(A, id, { expectedCod: 0 })).rejects.toMatchObject({ code: 'CASH_UNCLEAR' });
    const r = await markCashOnDelivery(A, id, 'user-1');
    expect(r).toMatchObject({ amount: 105000, replayed: false });
    const rows = await cashRows(A, id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 105000, status: 'cod_pending' });
    const card = await shippingCarrierService.getShipmentForOrder(A, id);
    expect(card.cash).toEqual({ ok: true, amount: 105000, why: 'cod_row' });
    await book(A, id, { expectedCod: 105000 });
    expect(h.adapter.createShipment.mock.calls[0][1].codAmount).toBe(105000);
    expect((await shipmentOf(A, id))?.codAmount).toBe(105000);
  });

  it('pressing twice makes one row', async () => {
    const id = await order(A, { total: 125000, cod: null });
    await markCashOnDelivery(A, id, 'user-1');
    const again = await markCashOnDelivery(A, id, 'user-1');
    expect(again).toMatchObject({ amount: 125000, replayed: true });
    expect(await cashRows(A, id)).toHaveLength(1);
  });

  it('refused with a plain sentence and no row: paid, InstaPay waiting, a link open, cancelled, nothing owed', async () => {
    const paid = await order(A, { total: 125000, paid: true, cod: null });
    await expect(markCashOnDelivery(A, paid, 'u')).rejects.toMatchObject({ code: 'ALREADY_PAID' });

    const insta = await order(A, { total: 125000, cod: null, instapay: true });
    await expect(markCashOnDelivery(A, insta, 'u')).rejects.toMatchObject({
      code: 'PAYMENT_WAITING',
    });

    const link = await order(A, { total: 125000, cod: null });
    await addPayment(A, link, 'paymob', 'pending', 125000, true);
    await expect(markCashOnDelivery(A, link, 'u')).rejects.toMatchObject({
      code: 'PAYMENT_WAITING',
    });

    const gone = await order(A, { total: 125000, cod: null, status: 'cancelled' });
    await expect(markCashOnDelivery(A, gone, 'u')).rejects.toMatchObject({
      code: 'ORDER_NOT_PAYABLE',
    });

    const covered = await order(A, { total: 20000, wallet: 20000, cod: null });
    await expect(markCashOnDelivery(A, covered, 'u')).rejects.toMatchObject({
      code: 'NOTHING_OWED',
    });

    for (const id of [paid, insta, link, gone, covered])
      expect(await cashRows(A, id)).toHaveLength(0);
  });

  it('refused when a capture the books HOLD was taken: link expired afterwards, or link declined first', async () => {
    const held = JSON.stringify({ amountMismatch: true, paidAmount: 100000 });
    const setMeta = (id: string, provider: string, status: string) =>
      sql(
        A,
        `UPDATE payments SET metadata = ? WHERE id = ?`,
        held,
        `x-${provider}-${status}-${id}`
      );
    // 1: the link was captured with another amount (held, the row keeps `pending`), then the order went `failed` on the expiry notice
    const expired = await order(A, { total: 130000, cod: null });
    await addPayment(A, expired, 'paymob', 'pending', 130000, true);
    await setMeta(expired, 'paymob', 'pending');
    await sql(A, `UPDATE orders SET payment_status = 'failed' WHERE id = ?`, expired);
    await sql(A, `UPDATE payments SET status = 'failed' WHERE order_id = ?`, expired);
    await expect(markCashOnDelivery(A, expired, 'u')).rejects.toMatchObject({
      code: 'PAYMENT_TAKEN',
    });
    // 2: the link was declined first, then a capture was held on that row
    const declined = await order(A, { total: 130000, cod: null });
    await addPayment(A, declined, 'paymob', 'failed', 130000, true);
    await setMeta(declined, 'paymob', 'failed');
    await expect(markCashOnDelivery(A, declined, 'u')).rejects.toMatchObject({
      code: 'PAYMENT_TAKEN',
    });
    // a plain declined link with nothing taken still allows cash
    const plain = await order(A, { total: 130000, cod: null });
    await addPayment(A, plain, 'paymob', 'failed', 130000, true);
    await expect(markCashOnDelivery(A, plain, 'u')).resolves.toMatchObject({ replayed: false });
    for (const id of [expired, declined]) expect(await cashRows(A, id)).toHaveLength(0);
    expect(await cashRows(A, plain)).toHaveLength(1);
  });

  it('six presses at the same moment make one cash row', async () => {
    const id = await order(A, { total: 125000, cod: null });
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => markCashOnDelivery(A, id, 'u'))
    );
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(6);
    expect(await cashRows(A, id)).toHaveLength(1);
  });

  it('refused when the shop switched cash on delivery off, and for gold lines the shop wants prepaid', async () => {
    const off = await order(A, { total: 125000, cod: null });
    await cashSwitch(A, false);
    try {
      await expect(markCashOnDelivery(A, off, 'u')).rejects.toMatchObject({
        code: 'COD_NOT_AVAILABLE',
      });
    } finally {
      await cashSwitch(A, true);
    }
    expect(await cashRows(A, off)).toHaveLength(0);

    const gold = await order(A, { total: 125000, cod: null });
    await sql(A, `UPDATE order_items SET gold_snapshot = '{"karat":21}' WHERE order_id = ?`, gold);
    await expect(markCashOnDelivery(A, gold, 'u')).rejects.toMatchObject({
      code: 'GOLD_PREPAID_ONLY',
    });
    expect(await cashRows(A, gold)).toHaveLength(0);
  });

  it('delivered = paid, as for a checkout cash order', async () => {
    const id = await order(A, { total: 125000, cod: null, status: 'shipped' });
    await markCashOnDelivery(A, id, 'u');
    await runInStoreScope(A, () => OrderService.updateStatus(A, id, 'delivered' as never));
    const o = (await (await realRepo.storeWriter(A)).order.findFirst({ where: { id } })) as {
      status: string;
      paymentStatus: string;
    };
    expect(o).toMatchObject({ status: 'delivered', paymentStatus: 'paid' });
  });

  it('an order edited afterwards leaves no stale amount: the booking refuses it', async () => {
    const id = await order(A, { total: 125000, cod: null });
    await markCashOnDelivery(A, id, 'u');
    await sql(A, `UPDATE orders SET total = 150000 WHERE id = ?`, id);
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'CASH_UNCLEAR',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('a later payment: the booking collects 0, as for any cash order', async () => {
    const id = await order(A, { total: 125000, cod: null });
    await markCashOnDelivery(A, id, 'u');
    await sql(A, `UPDATE orders SET payment_status = 'paid' WHERE id = ?`, id);
    await book(A, id, { expectedCod: 0 });
    expect((await shipmentOf(A, id))?.codAmount).toBe(0);
  });

  it("two shops: one shop can never set cash on the other shop's order", async () => {
    const idA = await order(A, { total: 125000, cod: null });
    await expect(markCashOnDelivery(B, idA, 'u')).rejects.toMatchObject({ statusCode: 404 });
    expect(await cashRows(A, idA)).toHaveLength(0);
    const idB = await order(B, { total: 90000, cod: null });
    await markCashOnDelivery(B, idB, 'u');
    expect(await cashRows(A, idA)).toHaveLength(0);
    expect(await cashRows(B, idB)).toHaveLength(1);
  });
});

describe('C: a parcel returned to the shop', () => {
  const { bostaCarrier } = realBosta;
  beforeEach(() => {
    // the cancel's follow-up events (no job subscribes to them in this harness): the order and stock writes are what is judged
    vi.spyOn(inngest, 'send').mockImplementation((async () => ({ ids: [] })) as never);
  });
  const webhook = (tracking: string, state: number, at: number, type = 'RTO') =>
    bostaCarrier.processWebhook({ trackingNumber: tracking, state, type, timeStamp: at }, {});
  const inStock = async (s: string) =>
    (
      (await realRepo.storeWriter(s)).product.findFirst({ where: { id: 'p1' } }) as Promise<{
        inventory: number;
      }>
    ).then(p => p.inventory);
  const orderStatus = async (s: string, id: string) =>
    (
      (await (await realRepo.storeWriter(s)).order.findFirst({ where: { id } })) as {
        status: string;
      }
    ).status;
  const onTheWay = async (s: string, tracking: string) => {
    const id = await order(s, { total: 125000, cod: 125000, status: 'shipped' });
    const row = (await (
      await realRepo.storeWriter(s)
    ).shipment.create({
      data: {
        storeId: s,
        orderId: id,
        carrier: 'bosta',
        status: 'out_for_delivery',
        trackingNumber: tracking,
        codAmount: 125000,
        createAttempts: 1,
        pickupAddress: {},
        deliveryAddress: {},
      } as never,
    })) as { id: string };
    return { id, shipmentId: row.id };
  };
  const apply = (s: string, shipmentId: string, ev: NonNullable<ReturnType<typeof webhook>>) =>
    runInStoreScope(s, () =>
      shippingCarrierService.applyTrackingEntries(
        shipmentId,
        [{ status: ev.status, timestamp: ev.timestamp, description: ev.description }],
        'carrier_webhook'
      )
    );

  it('returned to the shop: order cancelled, stock back once; a repeat or a late event changes nothing', async () => {
    const { id, shipmentId } = await onTheWay(A, 'RTO-1');
    const before = await inStock(A);
    const back = webhook('RTO-1', 46, T0 + 50_000);
    expect(back?.status).toBe('returned');
    expect((await apply(A, shipmentId, back!)).applied).toBe(true);
    expect(await orderStatus(A, id)).toBe('cancelled');
    expect(await inStock(A)).toBe(before + 1);

    // the same event again, a later copy of it, and an old in-flight event: nothing moves twice
    expect((await apply(A, shipmentId, back!)).applied).toBe(false);
    await apply(A, shipmentId, webhook('RTO-1', 46, T0 + 90_000)!);
    await apply(A, shipmentId, webhook('RTO-1', 41, T0 + 10_000)!);
    expect(await inStock(A)).toBe(before + 1);
    expect((await shipmentOf(A, id))?.status).toBe('returned');
    expect(await orderStatus(A, id)).toBe('cancelled');
  });

  it('delivered by the courier webhook: the order is delivered and `order/delivered` {storeId, orderId} is sent (it starts the first-delivered mail)', async () => {
    const { id, shipmentId } = await onTheWay(A, 'DLV-1');
    const sent = inngest.send as unknown as {
      mock: { calls: Array<[unknown]> };
      mockClear: () => void;
    };
    sent.mockClear();
    const done = webhook('DLV-1', 45, T0 + 60_000, 'SEND');
    expect(done?.status).toBe('delivered');
    expect((await apply(A, shipmentId, done!)).applied).toBe(true);
    expect(await orderStatus(A, id)).toBe('delivered');
    const events = sent.mock.calls.map(c => c[0] as { name?: string; data?: unknown });
    const mine = (e: { data?: unknown }) =>
      (e.data as { orderId?: string } | undefined)?.orderId === id;
    expect(events.filter(e => e.name === 'order/delivered' && mine(e))).toEqual([
      { name: 'order/delivered', data: { orderId: id, storeId: A } },
    ]);
  });

  it('an unknown state changes nothing (the adapter answers null, the service ignores it)', async () => {
    const { shipmentId, id } = await onTheWay(A, 'RTO-2');
    expect(webhook('RTO-2', 999, T0)).toBeNull();
    expect((await shipmentOf(A, id))?.id).toBe(shipmentId);
    expect((await shipmentOf(A, id))?.status).toBe('out_for_delivery');
  });

  // The poll, through the service: the REAL adapter reads a documented answer, the service folds it into the stored history.
  const pollWith = (data: Record<string, unknown>) => {
    const real = new realBosta.BostaCarrier({
      baseUrl: 'http://bosta.test/api/v2',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ success: true, data }), { status: 200 })) as never,
    });
    h.adapter.capabilities.polling = true;
    h.adapter.trackShipment.mockImplementation((_c: unknown, tn: string) =>
      real.trackShipment({ apiKey: 'k' }, tn)
    );
  };
  const stored = async (s: string, id: string) =>
    (await shipmentOf(s, id)) as { id: string; status: string; statusHistory: unknown[] };
  const afterPoll = async (s: string, shipmentId: string) => {
    await runInStoreScope(s, () => shippingCarrierService.updateShipmentStatus(shipmentId));
  };
  const documented = (over: Record<string, unknown>) => ({
    type: { code: 10, value: 'Send' },
    history: [{ title: 'Created', date: '2026-12-08T10:00:00.000Z', subs: [] }],
    ...over,
  });

  it('a poll in the documented shape moves the parcel once, and asking again adds nothing', async () => {
    const { id, shipmentId } = await onTheWay(A, 'POLL-1');
    await sql(
      A,
      `UPDATE shipments SET status = 'created', status_history = ? WHERE id = ?`,
      JSON.stringify([{ status: 'created', timestamp: '2026-12-08T10:00:00.000Z' }]),
      shipmentId
    );
    pollWith(
      documented({
        state: { code: 30, value: 'In transit between Hubs' },
        updatedAt: '2026-12-08T13:00:00.000Z',
      })
    );
    await afterPoll(A, shipmentId);
    const first = await stored(A, id);
    expect(first.status).toBe('in_transit');
    expect(first.statusHistory).toHaveLength(2);
    await afterPoll(A, shipmentId);
    const second = await stored(A, id);
    expect(second.status).toBe('in_transit');
    expect(second.statusHistory).toHaveLength(2);
  });

  it('an answer with no readable time anywhere changes nothing (it cannot be ordered against the stored history)', async () => {
    const { id, shipmentId } = await onTheWay(A, 'POLL-2');
    await sql(
      A,
      `UPDATE shipments SET status = 'created', status_history = ? WHERE id = ?`,
      JSON.stringify([{ status: 'created', timestamp: '2026-12-08T10:00:00.000Z' }]),
      shipmentId
    );
    pollWith({ type: { code: 10, value: 'Send' }, state: { code: 30, value: 'x' } });
    await afterPoll(A, shipmentId);
    expect((await stored(A, id)).status).toBe('created');
  });

  it('two shops: the return of one shop never touches the other shop', async () => {
    const a = await onTheWay(A, 'RTO-3');
    const b = await onTheWay(B, 'RTO-3'); // the same tracking number at the other shop
    const stockB = await inStock(B);
    await apply(A, a.shipmentId, webhook('RTO-3', 46, T0 + 5_000)!);
    expect(await orderStatus(A, a.id)).toBe('cancelled');
    expect(await orderStatus(B, b.id)).toBe('shipped');
    expect(await inStock(B)).toBe(stockB);
  });
});

describe('D: booking a never-confirmed order confirms it in the same step (first live order, 2026-12-14)', () => {
  const statuses = async (id: string) =>
    (
      (await (
        await realRepo.storeWriter(A)
      ).orderEvent.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } })) as Array<{
        fromStatus: string | null;
        toStatus: string;
      }>
    ).map(e => `${e.fromStatus}>${e.toStatus}`);

  it('a pending order is booked, confirmed and shipped, and BOTH changes are on record', async () => {
    const id = await order(A, { total: 125000, cod: 125000, status: 'pending' });
    await book(A, id, { expectedCod: 125000 });
    const o = (await (await realRepo.storeWriter(A)).order.findFirst({ where: { id } })) as {
      status: string;
    };
    expect(o.status).toBe('shipped');
    expect(await statuses(id)).toEqual(['pending>confirmed', 'confirmed>shipped']);
  });

  it('an already confirmed order records only the shipping', async () => {
    const id = await order(A, { total: 125000, cod: 125000, status: 'confirmed' });
    await book(A, id, { expectedCod: 125000 });
    expect(await statuses(id)).toEqual(['confirmed>shipped']);
  });

  const sent = () =>
    (
      inngest.send as unknown as {
        mock: { calls: Array<[{ name: string; data: { status?: string } }]> };
      }
    ).mock.calls
      .map(c => c[0])
      .filter(e => e?.name === 'order/status-changed')
      .map(e => e.data.status);

  it('failure order 1: the confirm fails -> NO courier call, the order stays Pending, nothing booked', async () => {
    const id = await order(A, { total: 125000, cod: 125000, status: 'pending' });
    const spy = vi
      .spyOn(OrderService, 'updateStatus')
      .mockRejectedValueOnce(new Error('db blip') as never);
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toBeTruthy();
    spy.mockRestore();
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
    expect(await shipmentOf(A, id)).toBeNull();
    const o = (await (await realRepo.storeWriter(A)).order.findFirst({ where: { id } })) as {
      status: string;
    };
    expect(o.status).toBe('pending');
    expect(await statuses(id)).toEqual([]);
  });

  it('failure order 2: the booking fails after the confirm -> a Confirmed order (never a parcel on a Pending one); the retry ships it', async () => {
    h.adapter.createShipment.mockRejectedValueOnce(new Error('carrier down'));
    const id = await order(A, { total: 125000, cod: 125000, status: 'pending' });
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toBeTruthy();
    const read = async () =>
      (
        (await (await realRepo.storeWriter(A)).order.findFirst({ where: { id } })) as {
          status: string;
        }
      ).status;
    expect(await read()).toBe('confirmed');
    expect(await statuses(id)).toEqual(['pending>confirmed']);
    await book(A, id, { expectedCod: 125000 });
    expect(await read()).toBe('shipped');
    expect(await statuses(id)).toEqual(['pending>confirmed', 'confirmed>shipped']);
  });

  it('ONE customer message: the internal confirm sends no fan-out (no "confirmed" mail, no second auto-ship); only "shipped" does', async () => {
    (inngest.send as unknown as { mockClear: () => void }).mockClear();
    const id = await order(A, { total: 125000, cod: 125000, status: 'pending' });
    await book(A, id, { expectedCod: 125000 });
    expect(sent()).toEqual(['shipped']);
  });
});

describe('E: the order timeline reads answer on a Durable Object store', () => {
  it('status events of a booked order, the shipment history and the audit-free order row all read', async () => {
    const id = await order(A, { total: 125000, cod: 125000, status: 'pending' });
    await book(A, id, { expectedCod: 125000 });
    const db = await realRepo.storeDb(A);
    const events = (await db.orderEvent.findMany({
      where: { storeId: A, orderId: id },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: { fromStatus: true, toStatus: true, createdAt: true },
    })) as Array<{ toStatus: string }>;
    expect(events.map(e => e.toStatus)).toEqual(['confirmed', 'shipped']);
    const shipment = await db.shipment.findFirst({
      where: { orderId: id, storeId: A },
      select: { statusHistory: true },
    });
    expect(shipment).not.toBeNull();
    const row = await db.order.findFirst({
      where: { id, storeId: A },
      select: { id: true, customerId: true, shippedAt: true, deliveredAt: true, createdAt: true },
    });
    expect(row?.id).toBe(id);
  });
});
