/**
 * The block rule at the carrier writer (`upsertCarrierConfig`), the one function the settings PUT, the confirm step and the assistant tool all
 * call: a carrier an admin turned off cannot be turned on there until an admin unblocks it, a block that lands after the write is rolled back
 * with the forced off write, an unreadable ledger refuses, and turning off / a save of an already-on carrier / manual delivery never read it.
 * The real activation ledger reader runs over a stubbed table; the credential gate itself is stubbed out (covered by carrier-credentials-merge).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  current: null as null | { enabled: boolean },
  ledger: vi.fn(),
  updateMany: vi.fn(),
  reads: [] as Array<unknown>,
  upsert: vi.fn(),
}));

vi.mock('@ebda/database', () => {
  const client: Record<string, unknown> = {
    shippingCarrierConfig: {
      findUnique: async () => (h.reads.length ? h.reads.shift() : h.current),
      upsert: (...a: unknown[]) => h.upsert(...a),
      updateMany: (...a: unknown[]) => h.updateMany(...a),
    },
    providerVerificationEvent: { findMany: (...a: unknown[]) => h.ledger(...a) },
  };
  client.$transaction = (fn: (c: unknown) => unknown) => Promise.resolve(fn(client));
  client.$queryRaw = async () => [];
  return {
    prisma: client,
    Prisma: {},
    withMoneyTx: (fn: (c: unknown) => unknown) => Promise.resolve(fn(client)),
    runInTenantContext: (_id: string, fn: () => unknown) => fn(),
    runInStoreScope: (_id: string, fn: () => unknown) => fn(),
  };
});
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn() },
}));
vi.mock('@api/middleware/security', () => ({ auditLog: vi.fn() }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn() }));
vi.mock('@api/services/email-queue.service', () => ({ emailQueue: { enqueue: vi.fn() } }));
vi.mock('@api/services/ai.service', () => ({ AIService: {} }));
vi.mock('@api/services/payment.service', () => ({ PaymentService: { clearCache: vi.fn() } }));

import { shippingCarrierService } from '@api/services/shipping-carrier.service';

const STORE = '00000000-0000-4000-8000-000000000001';
const BLOCKED = [{ op: 'activation.deactivated' }];
const saved = { config: { id: 'c1', enabled: true }, changed: [], disabledUntilRetested: false };
let save: ReturnType<typeof vi.fn>;
const offWrites = () => h.updateMany.mock.calls.filter(([a]: any[]) => a?.data?.enabled === false);

beforeEach(() => {
  h.current = { enabled: false };
  h.ledger.mockReset().mockResolvedValue([]);
  h.updateMany.mockReset().mockResolvedValue({ count: 1 });
  h.reads = [];
  h.upsert
    .mockReset()
    .mockImplementation(async (a: any) => ({ id: 'c1', ...(a.update ?? a.create) }));
  save = vi.fn().mockResolvedValue(saved);
  vi.spyOn(shippingCarrierService as any, 'saveCarrierConfig').mockImplementation(save as never);
});

describe('carrier writer: the block rule at the OFF -> ON write', () => {
  it('a blocked carrier cannot be turned on: PROVIDER_BLOCKED, nothing written', async () => {
    h.ledger.mockResolvedValue(BLOCKED);
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true })
    ).rejects.toMatchObject({ statusCode: 409, code: 'PROVIDER_BLOCKED' });
    expect(save).not.toHaveBeenCalled();
  });

  it('an admin unblock (or activation) after the block lifts it', async () => {
    h.ledger.mockResolvedValue([{ op: 'activation.unblocked' }]);
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true })
    ).resolves.toBe(saved);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a block that lands AFTER the write is rolled back with the forced off write, and the call fails', async () => {
    h.ledger.mockResolvedValueOnce([]).mockResolvedValue(BLOCKED);
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true })
    ).rejects.toMatchObject({ code: 'PROVIDER_BLOCKED' });
    expect(save).toHaveBeenCalledTimes(1);
    expect(offWrites()).toEqual([
      [{ where: { storeId: STORE, carrier: 'bosta' }, data: { enabled: false, isDefault: false } }],
    ]);
  });

  it('an unreadable ledger refuses to turn a carrier on (503) and writes nothing', async () => {
    h.ledger.mockRejectedValue(new Error('db down'));
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true })
    ).rejects.toMatchObject({ statusCode: 503, code: 'PROVIDER_STATE_UNAVAILABLE' });
    expect(save).not.toHaveBeenCalled();
  });

  it('turning off, saving an already-on carrier and manual delivery never read the ledger', async () => {
    h.ledger.mockRejectedValue(new Error('db down'));
    await shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: false });
    h.current = { enabled: true };
    await shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true });
    h.current = { enabled: false };
    await shippingCarrierService.upsertCarrierConfig(STORE, 'manual', { enabled: true });
    expect(save).toHaveBeenCalledTimes(3);
    expect(h.ledger).not.toHaveBeenCalled();
  });
});

describe('carrier writer: a save of a carrier that was read as ON never sets the switch', () => {
  const offRow = {
    id: 'c1',
    credentials: '',
    credentialHints: {},
    testMode: true,
    enabled: false,
    isDefault: false,
    settings: {},
    connectionTest: null,
  };

  it('the already-on path leaves the switch out of the save', async () => {
    h.current = { enabled: true };
    await shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', {
      enabled: true,
      settings: { note: 'x' },
    });
    expect(save).toHaveBeenCalledWith(STORE, 'bosta', { settings: { note: 'x' } });
  });

  it('the row is OFF by write time: the other settings are saved, the carrier stays off, the caller gets 409', async () => {
    vi.mocked(shippingCarrierService as any).saveCarrierConfig.mockRestore();
    h.reads = [{ enabled: true }, offRow]; // the read said ON; the write meets OFF
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', {
        enabled: true,
        settings: { note: 'x' },
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'PROVIDER_TURNED_OFF' });
    const written = h.upsert.mock.calls[0][0].update;
    expect(written.enabled).toBe(false);
    expect(written.settings).toEqual({ note: 'x' });
  });

  it('a default flag cannot ride along onto a carrier that is off at write time', async () => {
    vi.mocked(shippingCarrierService as any).saveCarrierConfig.mockRestore();
    h.reads = [{ enabled: true }, offRow];
    await expect(
      shippingCarrierService.upsertCarrierConfig(STORE, 'bosta', { enabled: true, isDefault: true })
    ).rejects.toMatchObject({ statusCode: 409, code: 'NOT_ENABLED' });
    expect(h.upsert).not.toHaveBeenCalled();
  });
});
