import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { runInStoreScope } from '@ebda/database';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { runMigrations } from '../src/cf/store-do/migrations';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

/**
 * Bosta for the first shop, on workerd with a REAL StoreDO (SQLite): the booking rules of AUTO-BOOK-DEFAULT-1 (supersedes COURIER-BOOK-BY-HAND-1).
 *
 *  - B: automatic booking for the enabled default courier unless its settings say `autoBook: false`, read fresh; a save stores a boolean as given;
 *  - C: ONE cash function for the booking: paid or wallet-covered = 0 (even with an old open cash row), the open cash row only when it
 *    equals total minus wallet, everything else is refused; the press carries the amount the merchant saw (409 when it changed);
 *  - D: after an attempt whose answer was lost or failed, the old courier is asked before any new booking or cancel;
 *  - places: one shop never reads another shop's order.
 * The courier adapter is a fake (no call to the real Bosta, no key); everything else (service, DO rows, money) is real.
 *
 * Red proofs (each turns the named tests red; recorded in the PR): remove the `cashForBooking` refusal in createShipmentForOrder ->
 * "refused" cash tests; remove the `expectedCod` compare -> "changed"; remove `assertNoEarlierParcel` -> "earlier attempt" tests;
 * revert `autoBookCarrier` to `autoBook === true` -> "autoBook" tests; revert the save to dropping autoBook -> "a save stores".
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
const { shippingCarrierService } = await import('../src/services/shipping-carrier.service');
const { bookShipment } = await import('../src/lib/inngest/functions/shipment-create');
const { cashForBooking } = await import('../src/services/carriers/booking-cash');

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };

const T0 = 1_700_000_000_000;
const A = '8a1c0000-0000-4000-8000-00000000000a';
const B = '8a1c0000-0000-4000-8000-00000000000b';
const C = '8a1c0000-0000-4000-8000-00000000000c';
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

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await mkStore(A);
  await mkStore(B);
  await mkStore(C);
});
beforeEach(async () => {
  for (const f of [...Object.values(h.adapter), ...Object.values(h.other)])
    if (typeof f === 'function' && 'mockReset' in f) f.mockReset();
  h.other.createShipment.mockResolvedValue({ trackingNumber: 'S-1', carrierShipmentId: 'S-1' });
  h.adapter.createShipment.mockResolvedValue(booked);
  for (const st of [A, B, C]) await sql(st, `DELETE FROM store_config`); // the migration tests write the store-level record
  await bostaRow(A);
});

describe('cash: one rule for every booking (piastres)', () => {
  it('1,250.00 with 200.00 from the wallet: the courier collects 1,050.00', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: 105000 });
    expect(
      cashForBooking({
        status: 'confirmed',
        total: 125000,
        walletAmount: 20000,
        payments: [{ provider: 'cod', status: 'cod_pending', amount: 105000 }],
      })
    ).toEqual({ ok: true, amount: 105000, why: 'cod_row' });
    await book(A, id, { expectedCod: 105000 });
    expect(h.adapter.createShipment.mock.calls[0][1].codAmount).toBe(105000);
    expect((await shipmentOf(A, id))?.codAmount).toBe(105000);
  });

  it('paid after the cash row was made: 0, the old open row is ignored', async () => {
    const id = await order(A, { total: 125000, paid: true, cod: 125000 });
    await book(A, id, { expectedCod: 0 });
    expect(h.adapter.createShipment.mock.calls[0][1].codAmount).toBeUndefined();
    expect((await shipmentOf(A, id))?.codAmount).toBe(0);
  });

  it('the wallet covers the whole total: 0', async () => {
    const id = await order(A, { total: 20000, wallet: 20000, cod: null });
    await book(A, id, { expectedCod: 0 });
    expect(h.adapter.createShipment.mock.calls[0][1].codAmount).toBeUndefined();
  });

  it('refused: the cash row differs from what is still owed (nothing booked, no row)', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: 125000 });
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'CASH_UNCLEAR',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
    expect(await shipmentOf(A, id)).toBeNull();
  });

  it('refused: unpaid with no cash row (a phone order)', async () => {
    const id = await order(A, { total: 125000, cod: null });
    await expect(book(A, id, { expectedCod: 0 })).rejects.toMatchObject({ code: 'CASH_UNCLEAR' });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('refused: an InstaPay transfer is still waiting', async () => {
    const id = await order(A, { total: 125000, cod: 125000, instapay: true });
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'CASH_UNCLEAR',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('changed: the amount the merchant saw is no longer the amount: 409, nothing booked', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: 105000 });
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'COD_CHANGED',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('the card and the booking use the same function; paid after booking warns', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    const card = await shippingCarrierService.getShipmentForOrder(A, id);
    expect(card.cash).toEqual({ ok: true, amount: 125000, why: 'cod_row' });
    expect(card.cashWarning).toBeNull();
    await book(A, id, { expectedCod: 125000 });
    await sql(A, `UPDATE orders SET payment_status = 'paid' WHERE id = ?`, id);
    const after = await shippingCarrierService.getShipmentForOrder(A, id);
    expect(after.cashWarning).toEqual({ booked: 125000, now: 0 });
  });
});

describe('autoBook: the enabled default courier books on confirm (AUTO-BOOK-DEFAULT-1)', () => {
  it('a default courier with NO autoBook key books by itself', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta');
    const out = await bookShipment({ storeId: A, orderId: id });
    expect(out).toMatchObject({ status: 'created' });
    expect(h.adapter.createShipment).toHaveBeenCalledTimes(1);
  });

  it('autoBook: false books nothing, read fresh (no 5 minute cache)', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta'); // warms the cache
    const w = await realRepo.storeWriter(A);
    await w.shippingCarrierConfig.updateMany({
      where: { storeId: A, carrier: 'bosta' },
      data: { settings: { autoBook: false } },
    });
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    const out = await bookShipment({ storeId: A, orderId: id });
    expect(out).toEqual({ skipped: 'auto_book_off' });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('a courier that is not the default is never booked by itself', async () => {
    await bostaRow(A, {}, false);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    const id = await order(A, { total: 125000, cod: 125000 });
    expect(await bookShipment({ storeId: A, orderId: id })).toEqual({ skipped: 'auto_book_off' });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('the manual carrier never books by itself, even as the default', async () => {
    const w = await realRepo.storeWriter(A);
    await w.shippingCarrierConfig.deleteMany({ where: { storeId: A } });
    await w.shippingCarrierConfig.create({
      data: {
        storeId: A,
        carrier: 'manual',
        credentials: '',
        credentialHints: {},
        testMode: true,
        enabled: true,
        isDefault: true,
        settings: {},
      } as never,
    });
    await shippingCarrierService.invalidateCarrierConfigCache(A);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
  });

  it('a save stores the boolean autoBook as given; a save without it keeps the stored value', async () => {
    const read = async () =>
      (
        (await (
          await realRepo.storeWriter(A)
        ).shippingCarrierConfig.findFirst({
          where: { storeId: A, carrier: 'bosta' },
        })) as { settings: Record<string, unknown> }
      ).settings.autoBook;
    await shippingCarrierService.upsertCarrierConfig(A, 'bosta' as never, {
      settings: { autoBook: false, packageSize: 'SMALL' },
    });
    expect(await read()).toBe(false);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    await shippingCarrierService.upsertCarrierConfig(A, 'bosta' as never, {
      settings: { packageSize: 'LARGE' },
    });
    expect(await read()).toBe(false); // absent keeps the stored value
    await shippingCarrierService.upsertCarrierConfig(A, 'bosta' as never, {
      settings: { autoBook: true },
    });
    expect(await read()).toBe(true);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta');
    await shippingCarrierService.upsertCarrierConfig(A, 'bosta' as never, {
      settings: { autoBook: 'yes' as never },
    });
    expect(await read()).toBe(true); // a non-boolean is dropped; the stored value stays
  });
});

describe('autoBook for stores that existed before it (AUTO-BOOK-EXISTING-1215: Yupa on, the rest off)', () => {
  const rerunMigration = (s: string) =>
    runInDurableObject(stubOf(s), (_i, st) => {
      st.storage.sql.exec(`DELETE FROM _migrations WHERE id = 'cf-0014_auto_book_existing_off'`);
      runMigrations(st.storage as never);
    });

  it('an existing store with an enabled default courier does NOT auto-book after the migration; Yupa does', async () => {
    await bostaRow(A, { packageSize: 'SMALL' }); // existing store: nobody ever chose autoBook
    await bostaRow(B, { packageSize: 'SMALL' });
    await sql(B, `UPDATE store_profile SET slug = 'yupa'`);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta'); // absent = ON before the migration
    await rerunMigration(A);
    await rerunMigration(B);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    const id = await order(A, { total: 125000, cod: 125000 });
    expect(await bookShipment({ storeId: A, orderId: id })).toEqual({ skipped: 'auto_book_off' });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
    expect(await shippingCarrierService.autoBookCarrier(B)).toBe('bosta');
    const row = (await (
      await realRepo.storeWriter(A)
    ).shippingCarrierConfig.findFirst({ where: { storeId: A } })) as {
      settings: Record<string, unknown>;
    };
    expect(row.settings).toEqual({ packageSize: 'SMALL', autoBook: false }); // other settings kept
    await sql(B, `UPDATE store_profile SET slug = 'slug-${B}'`);
  });

  it('a store that existed with NO courier rows stays OFF when it connects one later; a deleted-and-reconnected courier too', async () => {
    await rerunMigration(C); // C exists (has a profile) but has no courier row yet
    await bostaRow(C); // connected after the migration, no choice of its own
    expect(await shippingCarrierService.autoBookCarrier(C)).toBeNull();
    const w = await realRepo.storeWriter(C);
    await w.shippingCarrierConfig.deleteMany({ where: { storeId: C } }); // the merchant's opt-out row is gone
    await bostaRow(C);
    expect(await shippingCarrierService.autoBookCarrier(C)).toBeNull();
    await shippingCarrierService.upsertCarrierConfig(C, 'bosta' as never, {
      settings: { autoBook: true },
    });
    expect(await shippingCarrierService.autoBookCarrier(C)).toBe('bosta'); // the merchant can still opt in
    await sql(C, `DELETE FROM store_config`);
  });

  it('the Set default route path (setDefaultCarrier) hands a migrated-off store NO auto-book on the new default', async () => {
    await bostaRow(A, { autoBook: false });
    const w = await realRepo.storeWriter(A);
    await w.shippingCarrierConfig.create({
      data: {
        storeId: A,
        carrier: 'shipblu',
        credentials: '',
        credentialHints: {},
        testMode: true,
        enabled: true,
        isDefault: false,
        settings: {},
      } as never,
    });
    await shippingCarrierService.setDefaultCarrier(A, 'shipblu' as never);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    const row = (await w.shippingCarrierConfig.findFirst({
      where: { storeId: A, carrier: 'shipblu' },
    })) as { settings: Record<string, unknown>; isDefault: boolean };
    expect(row.isDefault).toBe(true);
    expect(row.settings.autoBook).toBe(false); // the admin switch reads this
  });

  it('a store-level setting that cannot be read: no booking, and nothing is written into a saved courier', async () => {
    const svc = shippingCarrierService as unknown as {
      storeAutoBookOff: (id: string) => Promise<boolean | undefined>;
    };
    const spy = vi.spyOn(svc, 'storeAutoBookOff').mockResolvedValue(undefined);
    try {
      expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull(); // fail closed for the booking decision
      await shippingCarrierService.upsertCarrierConfig(A, 'bosta' as never, {
        settings: { packageSize: 'LARGE' },
      });
      const row = (await (
        await realRepo.storeWriter(A)
      ).shippingCarrierConfig.findFirst({ where: { storeId: A, carrier: 'bosta' } })) as {
        settings: Record<string, unknown>;
      };
      expect(row.settings.autoBook).toBeUndefined(); // one failed read never becomes a stored opt-out
    } finally {
      spy.mockRestore();
    }
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta'); // read again: no store-level record, ON
  });

  it('no auto-booking until the store reports the migration applied', async () => {
    await sql(A, `DELETE FROM _migrations WHERE id = 'cf-0014_auto_book_existing_off'`);
    try {
      expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    } finally {
      await sql(
        A,
        `INSERT INTO _migrations (id, applied_at) VALUES ('cf-0014_auto_book_existing_off', ${T0})`
      );
    }
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta');
  });

  it('a store created after the migration has no store-level record, so absent = ON', async () => {
    await rerunMigration(A);
    await sql(A, `DELETE FROM store_config`); // a store created after the migration never got the record
    await bostaRow(A);
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('bosta');
  });

  it('making another courier the default does not turn auto-book back on for a store that opted out', async () => {
    await bostaRow(A, { autoBook: false });
    const w = await realRepo.storeWriter(A);
    await w.shippingCarrierConfig.create({
      data: {
        storeId: A,
        carrier: 'shipblu',
        credentials: '',
        credentialHints: {},
        testMode: true,
        enabled: true,
        isDefault: false,
        settings: {},
      } as never,
    });
    await shippingCarrierService.upsertCarrierConfig(A, 'shipblu' as never, { isDefault: true });
    expect(await shippingCarrierService.autoBookCarrier(A)).toBeNull();
    // the merchant can still switch it on for the new default
    await shippingCarrierService.upsertCarrierConfig(A, 'shipblu' as never, {
      settings: { autoBook: true },
    });
    expect(await shippingCarrierService.autoBookCarrier(A)).toBe('shipblu');
  });
});

describe('earlier attempt: the old courier is asked first', () => {
  it('found with the same cash: taken, the booking goes on', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: 105000 });
    await failedAttempt(A, id, 105000);
    h.adapter.lookupByReference.mockResolvedValue({ trackingNumber: 'T-9', cod: 105000 });
    await book(A, id, { expectedCod: 105000 });
    expect(h.adapter.lookupByReference.mock.calls[0][1]).toBe(id);
    expect(h.adapter.createShipment).toHaveBeenCalledTimes(1);
  });

  it('found with other cash: refused, nothing booked', async () => {
    const id = await order(A, { total: 125000, wallet: 20000, cod: 105000 });
    await failedAttempt(A, id, 125000);
    h.adapter.lookupByReference.mockResolvedValue({ trackingNumber: 'T-9', cod: 125000 });
    await expect(book(A, id, { expectedCod: 105000 })).rejects.toMatchObject({
      code: 'PARCEL_MAY_EXIST',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('the lookup fails (401/403, outage, unreadable): refused', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    h.adapter.lookupByReference.mockRejectedValue(new Error('403'));
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'PARCEL_LOOKUP_FAILED',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('none found: the booking goes on', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    h.adapter.lookupByReference.mockResolvedValue(null);
    await book(A, id, { expectedCod: 125000 });
    expect(h.adapter.createShipment).toHaveBeenCalledTimes(1);
  });

  it('cancelling a failed booking asks the courier first', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    const row = (await shipmentOf(A, id))!;
    h.adapter.lookupByReference.mockRejectedValue(new Error('down'));
    await expect(
      runInStoreScope(A, () => shippingCarrierService.cancelShipment(row.id))
    ).rejects.toMatchObject({ code: 'PARCEL_LOOKUP_FAILED' });
    expect((await shipmentOf(A, id))?.status).toBe('creation_failed');
  });
});

/** A shipment row in a chosen state: `creating` (aged by `ageMs`) or `cancelled` with a history, any courier. */
const rowOf = async (
  s: string,
  orderId: string,
  o: { status: string; carrier?: string; cod?: number; ageMs?: number; cancelled?: number }
) => {
  const w = await realRepo.storeWriter(s);
  const row = await w.shipment.create({
    data: {
      storeId: s,
      orderId,
      carrier: o.carrier ?? 'bosta',
      status: o.status,
      codAmount: o.cod ?? 0,
      createAttempts: 1,
      pickupAddress: {},
      deliveryAddress: {},
      statusHistory: Array.from({ length: o.cancelled ?? 0 }, () => ({ status: 'cancelled' })),
    } as never,
  });
  if (o.ageMs !== undefined)
    await sql(s, `UPDATE shipments SET updated_at = ? WHERE id = ?`, Date.now() - o.ageMs, row.id);
  return row;
};
const cancel = (s: string, id: string) =>
  runInStoreScope(s, () => shippingCarrierService.cancelShipment(id));
const STALE = 10 * 60_000;

describe('a booking that may have left a parcel: cancel never says "nothing was booked" on a guess', () => {
  it('a fresh `creating` row cannot be cancelled: 409, the courier is not asked, nothing changes', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    const row = await rowOf(A, id, { status: 'creating', cod: 125000, ageMs: 1000 });
    await expect(cancel(A, row.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SHIPMENT_IN_PROGRESS',
    });
    expect((await shipmentOf(A, id))?.status).toBe('creating');
    expect(h.adapter.cancelShipment).not.toHaveBeenCalled();
  });

  it('a stale `creating` row asks the courier first: lookup fails -> refused, row stays', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    const row = await rowOf(A, id, { status: 'creating', cod: 125000, ageMs: STALE });
    h.adapter.lookupByReference.mockRejectedValue(new Error('down'));
    await expect(cancel(A, row.id)).rejects.toMatchObject({ code: 'PARCEL_LOOKUP_FAILED' });
    expect((await shipmentOf(A, id))?.status).toBe('creating');
  });

  it('a stale `creating` row: a parcel with the same cash is cancelled at the courier', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    const row = await rowOf(A, id, { status: 'creating', cod: 125000, ageMs: STALE });
    h.adapter.lookupByReference.mockResolvedValue({ trackingNumber: 'T-7', cod: 125000 });
    h.adapter.cancelShipment.mockResolvedValue({ status: 'cancelled' });
    await cancel(A, row.id);
    expect(h.adapter.cancelShipment.mock.calls[0][1]).toBe('T-7');
    expect((await shipmentOf(A, id))?.status).toBe('cancelled');
  });

  it('a stale `creating` row with no parcel at the courier is cancelled (nothing booked)', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    const row = await rowOf(A, id, { status: 'creating', cod: 125000, ageMs: STALE });
    h.adapter.lookupByReference.mockResolvedValue(null);
    await cancel(A, row.id);
    expect(h.adapter.cancelShipment).not.toHaveBeenCalled();
    expect((await shipmentOf(A, id))?.status).toBe('cancelled');
  });

  it('failed booking, parcel found with the same cash: cancelled at the courier', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    const row = (await shipmentOf(A, id))!;
    h.adapter.lookupByReference.mockResolvedValue({ trackingNumber: 'T-8', cod: 125000 });
    h.adapter.cancelShipment.mockResolvedValue({ status: 'cancelled' });
    await cancel(A, row.id);
    expect(h.adapter.cancelShipment.mock.calls[0][1]).toBe('T-8');
    expect((await shipmentOf(A, id))?.status).toBe('cancelled');
  });

  it('failed booking, parcel found with other cash: refused, row stays', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    const row = (await shipmentOf(A, id))!;
    h.adapter.lookupByReference.mockResolvedValue({ trackingNumber: 'T-8', cod: 5000 });
    await expect(cancel(A, row.id)).rejects.toMatchObject({ code: 'PARCEL_MAY_EXIST' });
    expect((await shipmentOf(A, id))?.status).toBe('creation_failed');
  });

  it('failed booking at a courier that cannot look: refused, row stays', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    const row = (await shipmentOf(A, id))!;
    const look = h.adapter.lookupByReference;
    (h.adapter as { lookupByReference?: unknown }).lookupByReference = undefined;
    try {
      await expect(cancel(A, row.id)).rejects.toMatchObject({ code: 'PARCEL_MAY_EXIST' });
    } finally {
      h.adapter.lookupByReference = look;
    }
    expect((await shipmentOf(A, id))?.status).toBe('creation_failed');
  });
});

describe('earlier references of an order are looked up before a new booking', () => {
  it('Manual came between: a live parcel of the first reference blocks a new Bosta booking', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    // the first Bosta attempt was lost, then Manual was booked and cancelled: the row is `cancelled`, carrier manual
    await rowOf(A, id, { status: 'cancelled', carrier: 'manual', cancelled: 1 });
    h.adapter.lookupByReference.mockImplementation(async (_c: unknown, ref: string) =>
      ref === id ? { trackingNumber: 'T-1ST', cod: 125000 } : null
    );
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'PARCEL_MAY_EXIST',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });

  it('every earlier reference is asked (-r1 too), and none found books the new one', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await rowOf(A, id, { status: 'cancelled', carrier: 'manual', cancelled: 2 });
    h.adapter.lookupByReference.mockResolvedValue(null);
    await book(A, id, { expectedCod: 125000 });
    const asked = h.adapter.lookupByReference.mock.calls.map(c => c[1]);
    expect(asked).toEqual(expect.arrayContaining([id, `${id}-r1`]));
    expect(h.adapter.createShipment.mock.calls[0][1].merchantReference).toBe(`${id}-r2`);
  });

  it('an earlier lookup that fails refuses: nothing booked', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await rowOf(A, id, { status: 'cancelled', carrier: 'manual', cancelled: 1 });
    h.adapter.lookupByReference.mockRejectedValue(new Error('403'));
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'PARCEL_LOOKUP_FAILED',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
  });
});

describe('first booking never searches; a retry does', () => {
  it('a new order: the adapter is told it is the first attempt', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await book(A, id, { expectedCod: 125000 });
    expect(h.adapter.createShipment.mock.calls[0][1].firstAttempt).toBe(true);
    expect(h.adapter.lookupByReference).not.toHaveBeenCalled();
  });

  it('a retry after a failed booking is not a first attempt', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await failedAttempt(A, id, 125000);
    h.adapter.lookupByReference.mockResolvedValue(null);
    await book(A, id, { expectedCod: 125000 });
    expect(h.adapter.createShipment.mock.calls[0][1].firstAttempt).toBe(false);
  });
});

describe('every connected courier is asked for the earlier references', () => {
  const connectOther = async () => {
    const w = await realRepo.storeWriter(A);
    await w.shippingCarrierConfig.create({
      data: {
        storeId: A,
        carrier: 'shipblu',
        credentials: '',
        credentialHints: {},
        testMode: true,
        enabled: true,
        isDefault: false,
        settings: {},
      } as never,
    });
    await shippingCarrierService.invalidateCarrierConfigCache(A);
  };

  it('Bosta answer lost, Manual, cancel Manual, then ShipBlu: refused while the Bosta parcel may live', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await connectOther();
    await rowOf(A, id, { status: 'cancelled', carrier: 'manual', cancelled: 1 });
    h.adapter.lookupByReference.mockImplementation(async (_c: unknown, ref: string) =>
      ref === id ? { trackingNumber: 'T-LOST', cod: 125000 } : null
    );
    h.other.lookupByReference.mockResolvedValue(null);
    await expect(
      shippingCarrierService.createShipmentForOrder(A, id, 'shipblu' as never, {
        expectedCod: 125000,
      })
    ).rejects.toMatchObject({ code: 'PARCEL_MAY_EXIST' });
    expect(h.other.createShipment).not.toHaveBeenCalled();
  });

  it('nothing alive anywhere: the other courier books', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await connectOther();
    await rowOf(A, id, { status: 'cancelled', carrier: 'manual', cancelled: 1 });
    h.adapter.lookupByReference.mockResolvedValue(null);
    h.other.lookupByReference.mockResolvedValue(null);
    await shippingCarrierService.createShipmentForOrder(A, id, 'shipblu' as never, {
      expectedCod: 125000,
    });
    expect(h.other.createShipment).toHaveBeenCalledTimes(1);
  });
});

describe('cash after a cancelled backordered unit on an unpaid cash order', () => {
  it('refused with CASH_UNCLEAR (Manual is the way out); nothing booked, totals untouched', async () => {
    const id = await order(A, { total: 125000, cod: 125000 });
    await sql(
      A,
      `INSERT INTO order_events (id, store_id, order_id, to_status, metadata) VALUES ('ev-bo', ?, ?, 'backorder_line_cancelled', '{}')`,
      A,
      id
    );
    await expect(book(A, id, { expectedCod: 125000 })).rejects.toMatchObject({
      code: 'CASH_UNCLEAR',
    });
    expect(h.adapter.createShipment).not.toHaveBeenCalled();
    const card = await shippingCarrierService.getShipmentForOrder(A, id);
    expect(card.cash).toMatchObject({ ok: false, code: 'CASH_UNCLEAR' });
  });

  it('a paid order with such a cancel is still 0 (the courier collects nothing)', async () => {
    const id = await order(A, { total: 125000, paid: true, cod: null });
    await sql(
      A,
      `INSERT INTO order_events (id, store_id, order_id, to_status, metadata) VALUES ('ev-bo2', ?, ?, 'backorder_line_cancelled', '{}')`,
      A,
      id
    );
    await book(A, id, { expectedCod: 0 });
    expect(h.adapter.createShipment).toHaveBeenCalledTimes(1);
  });
});

describe('places: one shop never reads another shop order', () => {
  it("shop B cannot list the areas of shop A's order", async () => {
    h.adapter.places.mockResolvedValue({
      match: 'choose',
      regions: [],
      regionId: null,
      areas: [],
      areaId: null,
    });
    const id = await order(A, { total: 125000, cod: 125000 });
    expect((await shippingCarrierService.getPlacesForOrder(A, id, 'bosta' as never))?.match).toBe(
      'choose'
    );
    await bostaRow(B);
    await expect(
      shippingCarrierService.getPlacesForOrder(B, id, 'bosta' as never)
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
