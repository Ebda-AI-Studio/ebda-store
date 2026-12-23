/**
 * SELF-SERVICE gap A7 review: the legacy enable routes are not a bypass of the confirm step. A merchant turning a
 * non-manual provider ON through `/toggle` (or the payment PUT, or the carrier PUT) gets 409 CONFIRMATION_REQUIRED
 * pointing at /provider-activation/.../activate/preview; turning OFF stays free; manual providers (COD, InstaPay)
 * and super_admin are not affected.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const { mockPrisma, mockClearCache, mockAuditLog, currentUser, decryptSpy } = vi.hoisted(() => ({
  decryptSpy: vi.fn(),
  mockPrisma: {
    paymentConfig: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    store: { findUnique: vi.fn() },
    // the block check at the OFF -> ON write reads the activation ledger (nothing blocked here); a
    // super-admin enable also APPENDS its activation row
    providerVerificationEvent: { findMany: vi.fn(async () => []), create: vi.fn() },
    $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  mockClearCache: vi.fn(),
  mockAuditLog: vi.fn(),
  currentUser: { userId: 'admin-1', role: 'store_admin' as string, anonymous: false },
}));

vi.mock('@ebda/database', () => ({
  prisma: mockPrisma,
  // Type-only in the route file (`as PaymentProvider` / `: ProviderHealthStatus`
  // casts) — never dereferenced as a value at runtime, so undefined is fine.
  PaymentProvider: undefined,
  ProviderHealthStatus: undefined,
}));

vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: any, _s: any, n: any) => n(),
  requireRecentLogin: (_q: any, _s: any, n: any) => n(), // TEN-4 on main: the credential routes need a recent sign-in
}));
vi.mock('@api/middleware/auth', () => ({
  rejectImpersonated: (_q: any, _s: any, n: any) => n(),
  authenticate: (req: any, res: any, next: any) => {
    if (currentUser.anonymous) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'x' } });
      return;
    }
    req.user = { userId: currentUser.userId, role: currentUser.role };
    next();
  },
  authorize:
    (..._roles: string[]) =>
    (_req: any, _res: any, next: any) =>
      next(),
}));

vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
  checkStoreAccess: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('@api/middleware/tenant-context', () => ({
  tenantContext: (_req: any, _res: any, next: any) => next(),
  paymentSettingsRouteContext: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  auditLog: mockAuditLog,
}));

vi.mock('@api/services/payment.service', () => ({
  PaymentService: { clearCache: mockClearCache },
}));

// Reversible stand-in for AES-256-GCM so assertions can name the plaintext
// without a real ENCRYPTION_KEY, exactly like the encryption.service does
// (encrypt/decrypt are inverses) — `mask` is the REAL implementation
// (imported nowhere, reimplemented identically) so the masking-shape
// assertions exercise the real prefix+****+suffix behaviour.
vi.mock('@api/services/encryption.service', () => ({
  encryption: {
    encrypt: (v: string) => `CIPHERTEXT(${v})`,
    decrypt: (v: string) => {
      decryptSpy(v);
      return String(v).replace(/^CIPHERTEXT\(|\)$/g, '');
    },
    mask: (v: string, visibleChars = 4) => {
      if (!v || v.length <= visibleChars * 2) return '****';
      return `${v.substring(0, visibleChars)}****${v.substring(v.length - visibleChars)}`;
    },
  },
}));

vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The enable gate itself (a passing test of the stored credentials) is covered elsewhere: here it passes.
vi.mock('@api/services/payment-providers/provider-connection.service', async () => {
  const real = await vi.importActual<any>(
    '@api/services/payment-providers/provider-connection.service'
  );
  return { ...real, assertEnableAllowed: () => undefined };
});

let app: Express;
const STORE_ID = '11111111-1111-1111-1111-111111111111';
const BASE = '/api/v1/payment-settings';
beforeAll(async () => {
  const { default: router } = await import('@api/routes/payment-settings.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const server = express();
  server.use(express.json());
  server.use(BASE, router);
  server.use(errorHandler);
  app = server;
});
const row = (provider: string, isEnabled: boolean) => ({
  id: 'cfg-1',
  provider,
  storeId: STORE_ID,
  isEnabled,
  testMode: true,
  credentials: 'enc',
  connectionTest: { ok: true },
  settings: {},
});
beforeEach(() => {
  vi.clearAllMocks();
  currentUser.userId = 'admin-1';
  currentUser.role = 'store_admin';
  mockPrisma.store.findUnique.mockResolvedValue({ id: STORE_ID, ownerId: 'admin-1' });
  mockPrisma.providerVerificationEvent.create.mockReset().mockResolvedValue({});
  mockPrisma.paymentConfig.update.mockImplementation(async ({ data }: any) => ({
    ...row('kashier', false),
    ...data,
  }));
});
const toggle = (provider: string, enabled: boolean) =>
  request(app).post(`${BASE}/store/${STORE_ID}/${provider}/toggle`).send({ enabled });

describe('legacy enable routes need the confirm step', () => {
  it('toggle ON for a gateway is 409 CONFIRMATION_REQUIRED and writes nothing', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', false));
    const res = await toggle('kashier', true);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(res.body.error.message).toContain('/activate/preview');
    expect(mockPrisma.paymentConfig.update).not.toHaveBeenCalled();
  });
  it('turning OFF stays free', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
    expect((await toggle('kashier', false)).status).toBe(200);
  });
  it('a manual provider (COD) is not gated', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('cod', false));
    expect((await toggle('cod', true)).status).toBe(200);
  });
  it('super_admin keeps the override', async () => {
    currentUser.role = 'super_admin';
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', false));
    expect((await toggle('kashier', true)).status).toBe(200);
  });
  it('the payment PUT cannot flip a gateway on either', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', false));
    const res = await request(app)
      .put(`${BASE}/store/${STORE_ID}/kashier`)
      .send({ provider: 'kashier', isEnabled: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
  });
  describe('the block rule lives at the OFF -> ON write itself (even for a super_admin who skips the confirm step)', () => {
    const ledger = mockPrisma.providerVerificationEvent.findMany;
    const BLOCKED = [{ op: 'activation.deactivated' }];
    const offWrites = () =>
      mockPrisma.paymentConfig.updateMany.mock.calls.filter(
        ([a]: any[]) => a?.data?.isEnabled === false
      );
    const put = () =>
      request(app)
        .put(`${BASE}/store/${STORE_ID}/kashier`)
        .send({ provider: 'kashier', isEnabled: true });
    beforeEach(() => {
      currentUser.role = 'super_admin';
      mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', false));
      ledger.mockReset().mockResolvedValue([]);
    });

    it('a blocked gateway: the toggle and the PUT refuse before any write', async () => {
      ledger.mockResolvedValue(BLOCKED);
      for (const res of [await toggle('kashier', true), await put()]) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('PROVIDER_BLOCKED');
      }
      expect(mockPrisma.paymentConfig.update).not.toHaveBeenCalled();
    });
    it('a block that lands AFTER the write: the toggle and the PUT switch it off again and refuse', async () => {
      for (const send of [() => toggle('kashier', true), put]) {
        mockPrisma.paymentConfig.updateMany.mockClear();
        ledger.mockReset().mockResolvedValueOnce([]).mockResolvedValue(BLOCKED);
        const res = await send();
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('PROVIDER_BLOCKED');
        expect(offWrites()).toHaveLength(1);
      }
    });
    it('an unreadable ledger refuses to turn a gateway on (503) and writes nothing', async () => {
      ledger.mockRejectedValue(new Error('db down'));
      const res = await toggle('kashier', true);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('PROVIDER_STATE_UNAVAILABLE');
      expect(mockPrisma.paymentConfig.update).not.toHaveBeenCalled();
    });
    it('turning OFF, saving an already-on gateway and a manual provider never read the ledger', async () => {
      ledger.mockRejectedValue(new Error('db down'));
      mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
      mockPrisma.paymentConfig.update.mockImplementation(async ({ data }: any) => ({
        ...row('kashier', true),
        ...data,
      }));
      expect((await toggle('kashier', false)).status).toBe(200);
      expect((await put()).status).toBe(200);
      mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('cod', false));
      expect((await toggle('cod', true)).status).toBe(200);
      expect(ledger).not.toHaveBeenCalled();
    });
  });
  describe('an ordinary save never sets the switch of a provider that was read as on', () => {
    // the route read the row as ON; by write time the admin has turned it off (the row the write meets is OFF)
    beforeEach(() => {
      currentUser.role = 'store_admin';
      mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
      mockPrisma.paymentConfig.update.mockImplementation(async ({ data }: any) => ({
        ...row('kashier', false),
        ...data, // a write that carries isEnabled:true would set it back on
      }));
    });
    it('the settings PUT never writes the switch on the already-on path, saves the rest and answers 409', async () => {
      const res = await request(app)
        .put(`${BASE}/store/${STORE_ID}/kashier`)
        .send({ provider: 'kashier', isEnabled: true, displayName: 'Kashier shop' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PROVIDER_TURNED_OFF');
      const data = mockPrisma.paymentConfig.update.mock.calls[0][0].data;
      expect('isEnabled' in data).toBe(false);
      expect(data.displayName).toBe('Kashier shop'); // the merchant's other settings are not lost
    });
    it('the toggle never SETS the switch on the already-on path: it only proceeds while the row is still on', async () => {
      currentUser.role = 'super_admin';
      mockPrisma.paymentConfig.updateMany.mockResolvedValue({ count: 0 }); // the conditional write met an OFF row
      const res = await toggle('kashier', true);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PROVIDER_TURNED_OFF');
      // the sentence is bilingual and true for a merchant whose provider the team blocked: no "turn it on again", no claim about saved settings
      const msg = String(res.body.error.message);
      expect(msg).toMatch(/[؀-ۿ]/);
      expect(msg).toContain('contact support');
      expect(msg).not.toMatch(/turn it on again|were saved/i);
      expect(mockPrisma.paymentConfig.update).not.toHaveBeenCalled();
      expect(mockPrisma.paymentConfig.updateMany.mock.calls[0][0].where).toMatchObject({
        isEnabled: true,
      });
    });
    it('an ordinary save on a provider that stays on works, and the toggle on an already-on provider is fine', async () => {
      mockPrisma.paymentConfig.update.mockImplementation(async ({ data }: any) => ({
        ...row('kashier', true),
        ...data,
      }));
      mockPrisma.paymentConfig.updateMany.mockResolvedValue({ count: 1 });
      const put = await request(app)
        .put(`${BASE}/store/${STORE_ID}/kashier`)
        .send({ provider: 'kashier', isEnabled: true, displayName: 'Kashier shop' });
      expect(put.status).toBe(200);
      currentUser.role = 'super_admin'; // a merchant's toggle-on of a gateway always needs the activation screen
      expect((await toggle('kashier', true)).status).toBe(200);
    });
  });
  it('the carrier PUT is wired to the same gate, on the one "was it on" answer the ledger row obeys too', () => {
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/routes/shipping-carrier.routes.ts'),
      'utf8'
    );
    // gated on the off -> on transition only, and the row is read ONCE: the confirm gate and the ledger row below both use
    // that answer, so a re-send for a carrier that is already on is neither refused nor ledgered.
    expect(src).toMatch(/const wasOn =[\s\S]{0,160}?isCarrierOnNow\(storeId, carrier\)/);
    expect(src).toMatch(
      /if \(body\.enabled === true && !wasOn\) refuseUnconfirmedEnable\(req\.user\?\.role, carrier\)/
    );
  });
});

describe('adminEnableNeedsLedger', () => {
  it('is true only for a super_admin enabling a non-manual provider', async () => {
    const { adminEnableNeedsLedger } = await import('@api/lib/provider-confirm-gate');
    expect(adminEnableNeedsLedger('super_admin', 'kashier')).toBe(true);
    expect(adminEnableNeedsLedger('store_admin', 'kashier')).toBe(false);
    expect(adminEnableNeedsLedger('super_admin', 'cod')).toBe(false);
    expect(adminEnableNeedsLedger('super_admin', 'no-such-provider')).toBe(false);
  });
});

describe('a super-admin enable leaves its activation ledger row (the #782 override)', () => {
  const ledgerCreate = () => mockPrisma.providerVerificationEvent.create;
  beforeEach(() => {
    currentUser.role = 'super_admin';
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', false));
    // the block check reads the ledger; a case above leaves that read rejecting (503), so start from "nothing blocked"
    mockPrisma.providerVerificationEvent.findMany.mockReset().mockResolvedValue([]);
  });

  it('the toggle leaves an activation.activated_admin ledger row', async () => {
    expect((await toggle('kashier', true)).status).toBe(200);
    expect(ledgerCreate()).toHaveBeenCalledWith({
      data: expect.objectContaining({
        provider: 'kashier',
        sourceStoreId: STORE_ID,
        op: 'activation.activated_admin',
        mode: 'sandbox',
      }),
    });
  });
  it('the payment PUT override (off -> on) leaves a ledger row too', async () => {
    mockPrisma.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
    mockPrisma.paymentConfig.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .put(`${BASE}/store/${STORE_ID}/kashier`)
      .send({ provider: 'kashier', isEnabled: true });
    expect(res.status).toBe(200);
    expect(ledgerCreate()).toHaveBeenCalledWith({
      data: expect.objectContaining({ op: 'activation.activated_admin' }),
    });
  });
  it('turning OFF, or enabling a manual provider, writes no ledger row', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
    await toggle('kashier', false);
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('cod', false));
    await toggle('cod', true);
    expect(ledgerCreate()).not.toHaveBeenCalled();
  });
  it('a failed ledger write switches the provider off again and answers an error', async () => {
    ledgerCreate().mockRejectedValue(new Error('db down'));
    const res = await toggle('kashier', true);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mockPrisma.paymentConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { isEnabled: false } })
    );
  });
  it('re-sending enabled:true for a provider that is already on writes no ledger row', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
    mockPrisma.paymentConfig.updateMany.mockResolvedValue({ count: 1 });
    expect((await toggle('kashier', true)).status).toBe(200);
    // a no-op enable must not cover an unledgered one: the reconcile job reads "covered" from any activation row
    expect(ledgerCreate()).not.toHaveBeenCalled();
  });
  it('a broken ledger on that re-enable leaves the provider ON (nothing to revert)', async () => {
    mockPrisma.paymentConfig.findFirst.mockResolvedValue(row('kashier', true));
    mockPrisma.paymentConfig.updateMany.mockResolvedValue({ count: 1 });
    ledgerCreate().mockRejectedValue(new Error('db down'));
    const res = await toggle('kashier', true);
    expect(res.status).toBe(200);
    // the request never turned this provider on, so a failed ledger write must not switch it off
    expect(mockPrisma.paymentConfig.update).not.toHaveBeenCalled();
  });
  it('`activate` (mode switch) cannot turn a carrier on', () => {
    // The ledger row itself is behaviour, not text: carrier-put-enable-transition.test.ts proves it on the route with a
    // super_admin override and with a re-send for a carrier that is already on. What is left here is the mode switch.
    const route = readFileSync(
      join(__dirname, '../../apps/api/src/routes/shipping-carrier.routes.ts'),
      'utf8'
    );
    // `activate` only picks the ACTIVE mode. The row's enabled flag is
    // `input.enabled ?? (existing.enabled && !mustDisable)`, so a mode switch can keep or clear it, never set it.
    const svc = readFileSync(
      join(__dirname, '../../apps/api/src/services/shipping-carrier.service.ts'),
      'utf8'
    );
    expect(svc).toContain(
      'const nextEnabled = input.enabled ?? (Boolean(existing?.enabled) && !mustDisable);'
    );
    expect(route).not.toMatch(/enabled:\s*body\.activate/);
  });
});
