import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

/**
 * The block rule at the carrier writer (`upsertCarrierConfig`), the one function the settings PUT, the confirm step and the assistant tool
 * all call, on workerd with a REAL StoreDO (SQLite) holding the carrier row: a carrier an admin turned off stays off until an admin
 * unblocks it; a block recorded during a save leaves the carrier off; an unreadable ledger refuses; turning off, a save of an
 * already-on carrier and manual delivery never read the ledger; and a carrier turned off during a save stays off
 * (the Durable Object write is conditional on the row it read).
 * Only the activation ledger (a platform table) and the credential gate are stubbed (the gate is covered by carrier-credentials-merge).
 */
const h = vi.hoisted(() => ({
  ledger: vi.fn(),
  /** runs before the Nth awaited operation on the carrier model (1-based) of the current test, or before its first WRITE (`'write'`:
   *  the moment of the save's conditional write, whatever number of reads came before it) */
  beforeOp: null as null | { at: number | 'write'; fn: () => Promise<void>; ran: boolean },
  ops: 0,
}));

vi.mock('../src/services/carriers/carrier-connection.service', async orig => ({
  ...(await orig<typeof import('../src/services/carriers/carrier-connection.service')>()),
  assertCarrierEnableAllowed: () => undefined,
}));
vi.mock('../src/lib/repo-factory', async orig => {
  const real = await orig<typeof import('../src/lib/repo-factory')>();
  const wrap = <T extends object>(client: T): T =>
    new Proxy(client, {
      get(target, key, recv) {
        const value = Reflect.get(target, key, recv);
        if (key !== 'shippingCarrierConfig') return value;
        return new Proxy(value as object, {
          get(model, op, r) {
            const fn = Reflect.get(model, op, r);
            if (typeof fn !== 'function') return fn;
            return async (...args: unknown[]) => {
              h.ops++;
              const hook = h.beforeOp;
              const writeOps = ['create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'];
              if (
                hook &&
                !hook.ran &&
                (hook.at === 'write' ? writeOps.includes(String(op)) : hook.at === h.ops)
              ) {
                hook.ran = true;
                await hook.fn();
              }
              return fn.apply(model, args);
            };
          },
        });
      },
    });
  return {
    ...real,
    storeWriter: async (id: string) => wrap(await real.storeWriter(id)),
    storeDb: async (id: string) => wrap(await real.storeDb(id)),
  };
});
// the activation ledger is a platform table: only its reader is stubbed, every other table keeps its real client
vi.mock('@ebda/database', async orig => {
  const real = await orig<typeof import('@ebda/database')>();
  return {
    ...real,
    // a dummy target: the real client is request-scoped and throws on any trap that reaches it outside a request
    prisma: new Proxy({} as typeof real.prisma, {
      get: (_target, key) =>
        key === 'providerVerificationEvent'
          ? { findMany: (...a: unknown[]) => h.ledger(...a) }
          : Reflect.get(real.prisma, key),
    }),
  };
});
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));

const realRepo =
  await vi.importActual<typeof import('../src/lib/repo-factory')>('../src/lib/repo-factory');
const { shippingCarrierService } = await import('../src/services/shipping-carrier.service');

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};

const T0 = 1_700_000_000_000;
const STORE = 'carrier-block-store';
const BLOCKED = [{ op: 'activation.deactivated', provider: 'bosta', createdAt: new Date(T0) }];

const row = async () =>
  (await realRepo.storeWriter(STORE)).shippingCarrierConfig.findUnique({
    where: { storeId_carrier: { storeId: STORE, carrier: 'bosta' } },
  });
/** the forced off write an admin deactivation makes, straight on the real DO */
const adminTurnsOff = async () => {
  await (
    await realRepo.storeWriter(STORE)
  ).shippingCarrierConfig.updateMany({
    where: { storeId: STORE, carrier: 'bosta' },
    data: { enabled: false, isDefault: false },
  });
};
const setRow = async (enabled: boolean) => {
  const w = await realRepo.storeWriter(STORE);
  const existing = await row();
  if (existing)
    await w.shippingCarrierConfig.updateMany({
      where: { storeId: STORE, carrier: 'bosta' },
      data: { enabled, isDefault: false },
    });
  else
    await w.shippingCarrierConfig.create({
      data: {
        storeId: STORE,
        carrier: 'bosta',
        credentials: '',
        credentialHints: {},
        testMode: true,
        enabled,
        isDefault: false,
        settings: {},
      } as never,
    });
};
const save = (
  input: Parameters<typeof shippingCarrierService.upsertCarrierConfig>[2],
  carrier = 'bosta'
) => shippingCarrierService.upsertCarrierConfig(STORE, carrier as never, input);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'do', 'active', ?5, ?5)"
  )
    .bind(STORE, 'Shop', `slug-${STORE}`, `owner-${STORE}`, T0)
    .run();
  await e.STORE_DO.get(e.STORE_DO.idFromName(STORE)).seed({
    products: [],
    store: {
      id: STORE,
      slug: `slug-${STORE}`,
      name: 'Shop',
      currency: 'EGP',
      ownerId: `owner-${STORE}`,
      createdAt: T0,
      updatedAt: T0,
    },
  });
});

beforeEach(async () => {
  h.ledger.mockReset().mockResolvedValue([]);
  h.beforeOp = null;
  h.ops = 0;
  await setRow(false);
});

describe('carrier writer on a Durable Object store: the block rule at the OFF -> ON write', () => {
  it('a blocked carrier cannot be turned on: PROVIDER_BLOCKED, the row stays off', async () => {
    h.ledger.mockResolvedValue(BLOCKED);
    await expect(save({ enabled: true })).rejects.toMatchObject({
      statusCode: 409,
      code: 'PROVIDER_BLOCKED',
    });
    expect((await row())?.enabled).toBe(false);
  });

  it('an admin unblock (or activation) after the block lifts it', async () => {
    h.ledger.mockResolvedValue([
      { op: 'activation.unblocked', provider: 'bosta', createdAt: new Date(T0) },
    ]);
    const out = await save({ enabled: true });
    expect(out.config.enabled).toBe(true);
    expect((await row())?.enabled).toBe(true);
  });

  it('a block recorded during the save leaves the carrier off and the call fails', async () => {
    h.ledger.mockResolvedValueOnce([]).mockResolvedValue(BLOCKED);
    await expect(save({ enabled: true })).rejects.toMatchObject({ code: 'PROVIDER_BLOCKED' });
    expect((await row())?.enabled).toBe(false);
  });

  it('an unreadable ledger refuses to turn a carrier on (503) and writes nothing', async () => {
    h.ledger.mockRejectedValue(new Error('db down'));
    await expect(save({ enabled: true })).rejects.toMatchObject({
      statusCode: 503,
      code: 'PROVIDER_STATE_UNAVAILABLE',
    });
    expect((await row())?.enabled).toBe(false);
  });

  it('turning off, saving an already-on carrier and manual delivery never read the ledger', async () => {
    h.ledger.mockRejectedValue(new Error('db down'));
    await setRow(true);
    await save({ enabled: false });
    expect((await row())?.enabled).toBe(false);
    await setRow(true);
    await save({ enabled: true, settings: { note: 'x' } });
    expect((await row())?.enabled).toBe(true);
    // manual delivery is not a connected carrier: the carrier writer answers its own refusal, and still never reads the ledger
    await expect(save({ enabled: true }, 'manual')).rejects.toMatchObject({
      code: 'NO_CREDENTIALS',
    });
    expect(h.ledger).not.toHaveBeenCalled();
  });
});

describe('carrier writer on a Durable Object store: a save of a carrier that was read as ON never sets the switch', () => {
  it('the save leaves the switch out: the stored value stays as it is', async () => {
    await setRow(true);
    const out = await save({ enabled: true, settings: { note: 'x' } });
    expect(out.config.enabled).toBe(true);
    expect(((await row())?.settings as Record<string, unknown>).note).toBe('x');
  });

  it('a carrier turned off during a save stays off (409) and the other settings are kept', async () => {
    await setRow(true);
    // the first carrier read says ON; the off is written right before the save's own read
    h.beforeOp = { at: 2, fn: adminTurnsOff, ran: false };
    await expect(save({ enabled: true, settings: { note: 'y' } })).rejects.toMatchObject({
      statusCode: 409,
      code: 'PROVIDER_TURNED_OFF',
    });
    expect(h.beforeOp.ran).toBe(true);
    const after = await row();
    expect(after?.enabled).toBe(false);
    expect((after?.settings as Record<string, unknown>).note).toBe('y');
  });

  it('a carrier turned off during a save stays off: the save is refused (409)', async () => {
    await setRow(true);
    // the off is written right before the save's conditional write (by kind, not by number: the save also reads the sibling couriers
    // for the auto-book default, AUTO-BOOK-EXISTING-1215, so the write is no longer the third operation)
    h.beforeOp = { at: 'write', fn: adminTurnsOff, ran: false };
    await expect(save({ enabled: true, settings: { note: 'z' } })).rejects.toMatchObject({
      statusCode: 409,
      code: 'CARRIER_CONFIG_CHANGED',
    });
    expect(h.beforeOp.ran).toBe(true);
    const after = await row();
    expect(after?.enabled).toBe(false);
    expect((after?.settings as Record<string, unknown>).note).not.toBe('z');
  });

  it('a default flag cannot be set on a carrier that is off', async () => {
    await setRow(true);
    h.beforeOp = { at: 2, fn: adminTurnsOff, ran: false };
    await expect(save({ enabled: true, isDefault: true })).rejects.toMatchObject({
      statusCode: 409,
      code: 'NOT_ENABLED',
    });
    const after = await row();
    expect(after?.enabled).toBe(false);
    expect(after?.isDefault).toBe(false);
  });
});
