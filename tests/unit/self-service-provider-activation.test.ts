/**
 * SELF-SERVICE gap A7 (task 12): a merchant turns on a payment gateway / carrier WITHOUT a super admin.
 *
 *  - step 1 (preview): the SERVER runs Test connection (nothing in the body can make it pass); a pass returns a
 *    single-use confirm token, a failure returns a plain sentence (AI explains, code decides) and no token;
 *  - step 2 (confirm): token bound to a hash of {provider, mode, that test run} + Idempotency-Key; replay, edited
 *    payload, other user and other store are refused; success enables the provider, appends an append-only ledger
 *    row, raises the P1 for the first connection; a failed ledger write switches the provider off again;
 *  - the super admin keeps `deactivate`; a store_admin cannot use it.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const m = vi.hoisted(() => {
  const state = {
    row: null as null | Record<string, any>,
    requests: [] as Array<Record<string, any>>,
    ledger: [] as Array<Record<string, any>>,
    result: { ok: true, code: 'ok', message: 'ok' } as {
      ok: boolean;
      code: string;
      message: string;
    },
    now: 1,
    ledgerFails: false,
    createRace: false,
    ledgerReadFails: false,
    offFails: false,
    offCalls: 0,
    kv: new Map<string, string>(),
    // Interleave seam: every awaited store call ticks; the hook runs ONCE, just before the `at`-th call (an admin action landing there).
    calls: 0,
    hook: null as null | {
      at: number;
      fn: () => Promise<unknown>;
      ran: boolean;
      label?: string; // count only calls with this label (e.g. the block row append)
      seen: number;
    },
  };
  const tick = async (label = '') => {
    state.calls++;
    const h = state.hook;
    if (!h || h.ran) return;
    const hit = h.label ? label === h.label && ++h.seen === h.at : state.calls === h.at;
    if (hit) {
      h.ran = true;
      await h.fn();
    }
  };
  return {
    state,
    tick,
    sendAlert: vi.fn(async () => undefined),
    auditLog: vi.fn(async () => undefined),
    triage: vi.fn(),
    reportCheck: vi.fn(async () => undefined),
    verified: vi.fn(async () => false),
    carrierUpsert: vi.fn(async () => ({})),
  };
});

vi.mock('@api/middleware/auth', async () => {
  const real = await vi.importActual<typeof import('@api/middleware/auth')>('@api/middleware/auth');
  return {
    ...real,
    authenticate: (req: any, _res: any, next: any) => {
      req.user = {
        userId: req.header('x-user') ?? 'u1',
        role: req.header('x-role') ?? 'store_admin',
        email: 'owner@example.test',
      };
      next();
    },
    rejectImpersonated: (_q: any, _s: any, n: any) => n(),
  };
});
vi.mock('@api/middleware/security', async () => {
  const real = await vi.importActual<typeof import('@api/middleware/security')>(
    '@api/middleware/security'
  );
  return { ...real, auditLog: m.auditLog };
});
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/00000000-0000-4000-8000-000000000001ccess', () => ({
  requireStoreAccess: (req: any, res: any, next: any) =>
    req.params.storeId === '00000000-0000-4000-8000-000000000001'
      ? next()
      : res.status(404).json({ success: false }),
}));
vi.mock('@api/middleware/rbac', () => ({
  requirePermission: () => (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/tenant-context', () => ({
  tenantContext: (_q: any, _s: any, n: any) => n(),
  storeScopeContext: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/lib/after-tenant-commit', () => ({
  deferAfterTenantCommit: async (_n: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/lib/platform-scope', () => ({
  asOperator: async (_u: string, fn: () => Promise<unknown>) => fn(),
  platformHubOnD1: async () => false,
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: m.sendAlert }));
vi.mock('@api/services/email-queue.service', () => ({ emailQueue: { enqueue: vi.fn() } }));
vi.mock('@api/services/payment.service', () => ({ PaymentService: { clearCache: vi.fn() } }));
vi.mock('@api/services/shipping-carrier.service', () => ({
  shippingCarrierService: {
    testConnection: vi.fn(),
    upsertCarrierConfig: m.carrierUpsert,
    invalidateCarrierConfigCache: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/services/ai.service', () => ({ AIService: { triageProviderCheck: m.triage } }));
vi.mock('@api/services/provider-verification.service', async () => {
  const real = await vi.importActual<any>('@api/services/provider-verification.service');
  return { ...real, isProviderVerified: m.verified, reportConnectionCheck: m.reportCheck };
});
vi.mock('@api/services/redis.service', () => {
  const client = {
    set: async (k: string, v: string, ..._a: unknown[]) => {
      const nx = _a.includes('NX');
      if (nx && m.state.kv.has(k)) return null;
      m.state.kv.set(k, v);
      return 'OK';
    },
    get: async (k: string) => m.state.kv.get(k) ?? null,
    del: async (k: string) => void m.state.kv.delete(k),
  };
  return {
    redis: { getClient: () => client, isAvailable: () => true, get: vi.fn(), set: vi.fn() },
  };
});
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    paymentConfig: {
      findFirst: async () => {
        await m.tick();
        return m.state.row ? { ...m.state.row } : null;
      },
    },
    shippingCarrierConfig: { findUnique: async () => null },
  }),
  storeWriter: async () => ({
    paymentConfig: {
      update: async ({ data }: any) => {
        await m.tick();
        m.state.row = { ...m.state.row!, ...data };
        return m.state.row;
      },
      // the forced OFF write (no merge, no gate)
      updateMany: async ({ data }: any) => {
        await m.tick();
        if (m.state.offFails && data.isEnabled === false) {
          m.state.offCalls++;
          throw new Error('off write failed');
        }
        m.state.row = { ...m.state.row!, ...data };
        return { count: 1 };
      },
    },
  }),
  storeRepo: async () => ({ backend: 'pg' }),
}));
vi.mock('@api/services/payment-providers/provider-connection.service', async () => {
  const real = await vi.importActual<any>(
    '@api/services/payment-providers/provider-connection.service'
  );
  return {
    ...real,
    runConnectionTest: async () => {
      const at = `t${m.state.now++}`;
      return {
        result: m.state.result,
        stored: {
          ok: m.state.result.ok,
          code: m.state.result.code,
          mode: 'sandbox',
          at,
          fingerprint: 'fp',
        },
      };
    },
    // The stored test is "current" while credentials are unchanged (a flag the test can flip).
    connectionTestLooksCurrent: (row: any) =>
      row.connectionTest?.ok === true && row.credentialsEdited !== true,
    connectionTestIsCurrent: (row: any) =>
      row.connectionTest?.ok === true && row.credentialsEdited !== true,
    assertEnableAllowed: (row: any) => {
      if (!(row.connectionTest?.ok === true && row.credentialsEdited !== true)) {
        const { AppError } = require('@api/middleware/error-handler');
        throw new AppError(409, 'CONNECTION_NOT_TESTED', 'not tested');
      }
    },
  };
});
vi.mock('@ebda/database', async () => {
  const real = await vi.importActual<any>('@ebda/database');
  const { state } = m;
  const prisma = {
    store: {
      findUnique: async () => ({
        id: '00000000-0000-4000-8000-000000000001',
        name: 'Shop A',
        ownerId: 'u1',
      }),
    },
    providerActivationRequest: {
      findFirst: async () => {
        await m.tick();
        return state.requests.find(r => ['requested', 'activated'].includes(r.status)) ?? null;
      },
      create: async ({ data }: any) => {
        await m.tick();
        // a concurrent confirm already inserted the live row: the unique index refuses this insert (Prisma P2002)
        if (state.createRace)
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        const r = { id: `req-${state.requests.length + 1}`, requestedAt: new Date(), ...data };
        state.requests.push(r);
        return r;
      },
      update: async ({ where, data }: any) => {
        await m.tick();
        const r = state.requests.find(x => x.id === where.id)!;
        Object.assign(r, data);
        return r;
      },
      findMany: async ({ where }: any) =>
        state.requests.filter(r => where.status === undefined || r.status === where.status),
      updateMany: async ({ where, data }: any) => {
        const hit = state.requests.filter(r => r.status === where.status);
        hit.forEach(r => Object.assign(r, data));
        return { count: hit.length };
      },
    },
    providerVerificationEvent: {
      create: async ({ data }: any) => {
        await m.tick(`ledger.create:${data.op}`);
        if (state.ledgerFails) throw new Error('db down');
        state.ledger.push(data);
        return data;
      },
      findMany: async ({ where, take }: any) => {
        await m.tick('ledger.read');
        if (state.ledgerReadFails) throw new Error('db down');
        return [...state.ledger]
          .reverse()
          .filter(
            l =>
              (where.provider === undefined || l.provider === where.provider) &&
              (where.sourceStoreId === undefined || l.sourceStoreId === where.sourceStoreId) &&
              where.op.in.includes(l.op)
          )
          .slice(0, take)
          .map(l => ({
            op: l.op,
            provider: l.provider,
            createdAt: l.createdAt ?? new Date(0),
          }));
      },
    },
  };
  return {
    ...real,
    prisma,
    withStore: async (_id: string, fn: any) => fn(prisma),
    storeDirectory: async () => [
      { id: '00000000-0000-4000-8000-000000000001', name: 'Shop A', slug: 'shop-a' },
    ],
    acrossStoresFlat: async (fn: any) => fn('00000000-0000-4000-8000-000000000001'),
  };
});

const HUMAN = { sentence: 'Check that the key belongs to this mode.' };
let app: Express;
beforeAll(async () => {
  const routes = await import('@api/routes/provider-activation.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/provider-activation', routes.default);
  app.use('/admin', routes.adminProviderActivationRoutes);
  app.use(errorHandler as any);
});
beforeEach(() => {
  const s = m.state;
  s.row = {
    id: 'cfg1',
    provider: 'kashier',
    storeId: '00000000-0000-4000-8000-000000000001',
    credentials: 'enc',
    isEnabled: false,
    testMode: true,
    connectionTest: null,
  };
  s.requests = [];
  s.ledger = [];
  s.result = { ok: true, code: 'ok', message: 'ok' };
  s.now = 1;
  s.ledgerFails = false;
  s.createRace = false;
  s.ledgerReadFails = false;
  s.offFails = false;
  s.offCalls = 0;
  s.calls = 0;
  s.hook = null;
  s.kv.clear();
  m.sendAlert.mockClear();
  m.auditLog.mockClear();
  m.reportCheck.mockClear();
  m.carrierUpsert.mockClear();
  m.verified.mockReset().mockResolvedValue(false);
  m.triage
    .mockReset()
    .mockResolvedValue({ en: HUMAN.sentence, ar: 'راجع إن المفتاح بتاع الوضع ده.' });
});

const FIRST_ATTEMPT = 'attempt-12345678';
const base = '/provider-activation/store/00000000-0000-4000-8000-000000000001/kashier/activate';
const preview = (role = 'store_admin', user = 'u1') =>
  request(app).post(`${base}/preview`).set('x-role', role).set('x-user', user).send({});
const confirm = (
  token: string,
  attempt = FIRST_ATTEMPT,
  role = 'store_admin',
  user = 'u1',
  path = base
) =>
  request(app)
    .post(`${path}/confirm`)
    .set('x-role', role)
    .set('x-user', user)
    .set('Idempotency-Key', attempt)
    .send({ confirmToken: token });

describe('step 1: the server runs the check', () => {
  it('a passing test returns a token and changes nothing yet', async () => {
    const res = await preview();
    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('ready');
    expect(res.body.data.confirmToken).toMatch(/\./);
    expect(m.state.row!.isEnabled).toBe(false);
    expect(m.state.ledger).toHaveLength(0);
  });

  it('a body claiming the test passed cannot make a failing test pass', async () => {
    m.state.result = { ok: false, code: 'bad_credentials', message: 'no' };
    const res = await request(app)
      .post(`${base}/preview`)
      .send({ test: { ok: true, code: 'ok' }, ok: true, passed: true, confirmToken: 'x' });
    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('failed');
    expect(res.body.data.confirmToken).toBeUndefined();
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('a failure returns the AI sentence, or the fixed sentence when the AI is unavailable', async () => {
    m.state.result = { ok: false, code: 'bad_credentials', message: 'no' };
    const ai = await preview();
    expect(ai.body.data.triage).toMatchObject({ en: HUMAN.sentence, source: 'ai' });
    m.triage.mockRejectedValue(new Error('ai down'));
    const fixed = await preview();
    expect(fixed.body.data.triage.source).toBe('fixed');
    expect(fixed.body.data.triage.en).toBe(fixed.body.data.check.messageEn);
  });

  it('an unreachable provider never spends an AI call', async () => {
    m.state.result = { ok: false, code: 'unreachable', message: 'x' };
    const res = await preview();
    expect(res.body.data.triage.source).toBe('fixed');
    expect(m.triage).not.toHaveBeenCalled();
  });

  it('a provider with no saved credentials is refused and nothing is tested', async () => {
    m.state.row!.credentials = null;
    expect((await preview()).status).toBe(422);
  });

  it('another store is 404, a customer 403, a non-owner store_admin 403', async () => {
    expect(
      (await request(app).post('/provider-activation/store/store-b/kashier/activate/preview'))
        .status
    ).toBe(404);
    expect((await preview('customer')).status).toBe(403);
    expect((await preview('store_admin', 'someone-else')).status).toBe(403);
  });
});

describe('step 2: confirm', () => {
  it('turns the provider on, writes the ledger row, the request row, the audit row and pages ops', async () => {
    const token = (await preview()).body.data.confirmToken;
    const res = await confirm(token);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ activated: true, provider: 'kashier', mode: 'sandbox' });
    expect(m.state.row!.isEnabled).toBe(true);
    expect(m.state.ledger).toEqual([
      expect.objectContaining({
        provider: 'kashier',
        sourceStoreId: '00000000-0000-4000-8000-000000000001',
        op: 'activation.activated_self',
      }),
    ]);
    expect(m.state.requests[0]).toMatchObject({ status: 'activated', decidedById: 'u1' });
    expect(m.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'provider_activation.self_activated',
        storeId: '00000000-0000-4000-8000-000000000001',
        userId: 'u1',
      })
    );
    await vi.waitFor(() =>
      expect(m.sendAlert).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'p1', source: 'provider.activation.first_connection' })
      )
    );
  });

  it('no Idempotency-Key = 400 and nothing is turned on', async () => {
    const token = (await preview()).body.data.confirmToken;
    const res = await request(app).post(`${base}/confirm`).send({ confirmToken: token });
    expect(res.status).toBe(400);
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('no token / a forged token = refused', async () => {
    await preview();
    expect(
      (await request(app).post(`${base}/confirm`).set('Idempotency-Key', FIRST_ATTEMPT).send({}))
        .status
    ).toBe(400);
    const forged = await confirm('a'.repeat(30) + '.' + 'b'.repeat(64));
    expect(forged.status).toBe(409);
    expect(forged.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('the same Idempotency-Key replays the first answer and enables once', async () => {
    const token = (await preview()).body.data.confirmToken;
    const a = await confirm(token, 'attempt-same-1234');
    const b = await confirm(token, 'attempt-same-1234');
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.data.replayed).toBe(true);
    expect(m.state.ledger).toHaveLength(1);
  });

  it('a token is single use: replaying it after the provider was switched off is refused', async () => {
    const token = (await preview()).body.data.confirmToken;
    expect((await confirm(token, 'attempt-aaaaaaaa')).status).toBe(200);
    // a deactivate switches it off AND closes the activated request (status `rejected`), so the token's claim no longer stands
    m.state.row!.isEnabled = false;
    m.state.requests[0].status = 'rejected';
    const replay = await confirm(token, 'attempt-bbbbbbbb');
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('CONFIRMATION_USED');
    expect(m.state.row!.isEnabled).toBe(false);
  });

  // WHAT THIS USED TO PIN: 409 ALREADY_ACTIVE. It moved with PROVIDERS-ACTIVATION-3's amendment (2026-12-12) - a recorded
  // activation is not final, since the same shape is a merchant re-enabling a provider an edit or a mode switch turned off.
  // The replay is idempotent instead: the provider stays on and the ledger gains nothing.
  it('the same token replayed while its activation stands is idempotent: 200 and still on', async () => {
    const token = (await preview()).body.data.confirmToken;
    expect((await confirm(token, 'attempt-cccccccc')).status).toBe(200);
    const replay = await confirm(token, 'attempt-dddddddd');
    expect(replay.status).toBe(200);
    expect(m.state.row!.isEnabled).toBe(true);
    // one ledger row per activation is pinned on workerd, where the real unique index can refuse the second append; this file's
    // ledger is an in-memory array that would happily hold two.
  });

  it('a lost claim race (the unique index refuses the insert) is 409 ALREADY_ACTIVE, never a 500, and the loser switches nothing on', async () => {
    const token = (await preview()).body.data.confirmToken;
    m.state.createRace = true;
    const res = await confirm(token, 'attempt-claimrace');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_ACTIVE');
    expect(m.state.row!.isEnabled).toBe(false);
    expect(m.state.ledger).toHaveLength(0);
  });

  it('a replay whose ledger append fails leaves a live gateway ON: this request never turned it on', async () => {
    const token = (await preview()).body.data.confirmToken;
    expect((await confirm(token, 'attempt-eeeeeeee')).status).toBe(200);
    m.state.ledgerFails = true; // the append throws something that is not a duplicate key
    const replay = await confirm(token, 'attempt-ffffffff');
    expect(replay.status).toBeGreaterThanOrEqual(500);
    // guarantee 3: a provider this request did not switch on is never switched off by its failure path
    expect(m.state.row!.isEnabled).toBe(true);
  });

  it('an edited payload is refused: a token from an older test run no longer matches', async () => {
    const first = (await preview()).body.data.confirmToken;
    await preview(); // a new test run replaces the proven payload
    const res = await confirm(first);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('a token minted for one user cannot be used by another', async () => {
    const token = (await preview()).body.data.confirmToken;
    const res = await confirm(token, 'attempt-cccccccc', 'super_admin', 'op-9');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFIRMATION_INVALID');
  });

  it('credentials edited after the preview: the gate refuses even with a valid token', async () => {
    const token = (await preview()).body.data.confirmToken;
    m.state.row!.credentialsEdited = true;
    const res = await confirm(token, 'attempt-dddddddd');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONNECTION_NOT_TESTED');
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('a failing off write is retried once, then pages ops (the provider may be on without its record)', async () => {
    const token = (await preview()).body.data.confirmToken;
    m.state.ledgerFails = true;
    m.state.offFails = true;
    const res = await confirm(token, 'attempt-offfail');
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(m.state.offCalls).toBe(2);
    expect(m.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'provider.activation.compensation_failed', level: 'p1' })
    );
    // the key stays claimed (nobody may retry on top of a provider that is still on)
    expect(m.state.kv.has([...m.state.kv.keys()].find(k => k.startsWith('idem:')) ?? '')).toBe(
      true
    );
  });

  it('a failed ledger write switches the provider off again and frees the key for a retry', async () => {
    const token = (await preview()).body.data.confirmToken;
    m.state.ledgerFails = true;
    const res = await confirm(token, 'attempt-eeeeeeee');
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(m.state.row!.isEnabled).toBe(false);
    // the request is marked failed (rejected + note), never left `activated` without its ledger row
    expect(m.state.requests[0]).toMatchObject({ status: 'rejected' });
    expect(m.state.requests[0].note).toMatch(/failed/);
    expect(m.state.kv.has([...m.state.kv.keys()].find(k => k.startsWith('idem:')) ?? '')).toBe(
      false
    );
  });

  it('an unverified provider pages ops (P1); a verified one does not', async () => {
    m.verified.mockResolvedValue(true);
    const token = (await preview()).body.data.confirmToken;
    await confirm(token);
    await new Promise(r => setTimeout(r, 20));
    expect(m.sendAlert).not.toHaveBeenCalled();
  });
});

describe('super admin overrides', () => {
  it('deactivate turns the provider off for one store, closes the request, appends a ledger row', async () => {
    const token = (await preview()).body.data.confirmToken;
    await confirm(token);
    const res = await request(app)
      .post('/admin/provider-activation/00000000-0000-4000-8000-000000000001/kashier/deactivate')
      .set('x-role', 'super_admin')
      .send({ note: 'chargeback abuse' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ provider: 'kashier', wasEnabled: true });
    expect(m.state.row!.isEnabled).toBe(false);
    expect(m.state.requests[0]).toMatchObject({ status: 'rejected', note: 'chargeback abuse' });
    expect(m.state.ledger.map(l => l.op)).toEqual([
      'activation.activated_self',
      'activation.deactivated',
    ]);
  });

  it('a store_admin cannot deactivate', async () => {
    const res = await request(app)
      .post('/admin/provider-activation/00000000-0000-4000-8000-000000000001/kashier/deactivate')
      .set('x-role', 'store_admin')
      .send({ note: 'because' });
    expect(res.status).toBe(403);
  });
});

describe('a super-admin deactivate sticks (blocked by admin)', () => {
  const deactivate = () =>
    request(app)
      .post('/admin/provider-activation/00000000-0000-4000-8000-000000000001/kashier/deactivate')
      .set('x-role', 'super_admin')
      .send({ note: 'chargeback abuse' });
  const unblock = (role = 'super_admin') =>
    request(app)
      .post('/admin/provider-activation/00000000-0000-4000-8000-000000000001/kashier/unblock')
      .set('x-role', role)
      .send({});

  it('after a deactivate the merchant cannot run the flow again, even with an older token', async () => {
    const early = (await preview()).body.data.confirmToken; // minted before the block
    const token = (await preview()).body.data.confirmToken;
    expect((await confirm(token)).status).toBe(200);
    expect((await deactivate()).status).toBe(200);
    const again = await preview();
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PROVIDER_BLOCKED');
    const replay = await confirm(early, 'attempt-ffffffff');
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('PROVIDER_BLOCKED');
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('a turn-off whose off write keeps failing is tried twice, pages ops and answers 503 (the block stays recorded)', async () => {
    expect(
      (await confirm((await preview()).body.data.confirmToken, 'attempt-offdeact')).status
    ).toBe(200);
    m.state.offFails = true;
    m.state.offCalls = 0;
    const res = await deactivate();
    expect(res.status, JSON.stringify(res.body)).toBe(503);
    expect(res.body.error.code).toBe('PROVIDER_STILL_ON');
    expect(m.state.offCalls).toBe(2);
    expect(m.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'provider.activation.compensation_failed', level: 'p1' })
    );
    expect(m.state.ledger.some(l => l.op === 'activation.deactivated')).toBe(true);
  });

  it('unblock lifts the flag; only super_admin can, and only when blocked', async () => {
    expect((await unblock()).status).toBe(409); // not blocked
    const token = (await preview()).body.data.confirmToken;
    await confirm(token);
    await deactivate();
    expect((await unblock('store_admin')).status).toBe(403);
    expect((await unblock()).status).toBe(200);
    expect((await preview()).body.data.outcome).toBe('ready');
    expect(m.state.ledger.map(l => l.op)).toContain('activation.unblocked');
  });
});

describe('the admin screen can lift a block', () => {
  const STORE = '00000000-0000-4000-8000-000000000001';
  const admin = (verb: 'get' | 'post', path: string) =>
    request(app)
      [verb](`/admin/provider-activation${path}`)
      .set('x-role', 'super_admin')
      .send({ note: 'turned off by the team' });
  const listed = async (status?: string) =>
    (await admin('get', status ? `?status=${status}` : '')).body.data.requests as any[];

  it('a blocked provider is listed as blocked, also without a request row; Activate refuses with the block code', async () => {
    const token = (await preview()).body.data.confirmToken;
    await confirm(token);
    await admin('post', `/${STORE}/kashier/deactivate`);
    const rows = await listed('rejected');
    expect(rows.filter(r => r.provider === 'kashier' && r.blocked)).not.toHaveLength(0);
    const act = await admin('post', `/${STORE}/kashier/activate`);
    expect(act.status).toBe(409);
    expect(act.body.error.code).toBe('PROVIDER_BLOCKED');
    // no request row at all (a verified provider never has one): still listed so it can be unblocked
    m.state.requests.length = 0;
    expect((await listed()).some(r => r.provider === 'kashier' && r.blocked)).toBe(true);
    expect((await admin('post', `/${STORE}/kashier/unblock`)).status).toBe(200);
    expect((await listed()).some(r => r.blocked)).toBe(false);
  });

  it('the list never says off while the provider is on: a blocked row carries providerOn from the store row', async () => {
    const token = (await preview()).body.data.confirmToken;
    await confirm(token);
    m.state.offFails = true; // the block is recorded, the off write keeps failing
    expect((await admin('post', `/${STORE}/kashier/deactivate`)).status).toBe(503);
    const stillOn = (await listed()).find(r => r.provider === 'kashier' && r.blocked);
    expect(stillOn?.providerOn).toBe(true);
    m.state.offFails = false;
    expect((await admin('post', `/${STORE}/kashier/deactivate`)).status).toBe(200);
    const off = (await listed()).find(r => r.provider === 'kashier' && r.blocked);
    expect(off?.providerOn).toBe(false);
  });
});

describe('guards around the feature', () => {
  it('the ledger is append-only in the database, and nothing in the API updates or deletes an event', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../packages/database/prisma/migrations/20261202000200_provider_activation_ledger_append_only/migration.sql'
      ),
      'utf8'
    );
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON provider_verification_events/);
    expect(sql).toMatch(/OLD\.op LIKE 'activation\.%'/);
    const svc = readFileSync(
      join(__dirname, '../../apps/api/src/services/provider-activation.service.ts'),
      'utf8'
    );
    const ver = readFileSync(
      join(__dirname, '../../apps/api/src/services/provider-verification.service.ts'),
      'utf8'
    );
    for (const src of [svc, ver]) {
      expect(src).not.toMatch(
        /providerVerificationEvent\.(update|updateMany|delete|deleteMany|upsert)/
      );
    }
  });

  it('the first-real-use alert ignores activation ledger rows', () => {
    const ver = readFileSync(
      join(__dirname, '../../apps/api/src/services/provider-verification.service.ts'),
      'utf8'
    );
    expect(ver).toMatch(/NOT: \{ op: \{ startsWith: 'activation\.' \} \}/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// The block holds against a merchant's own ledger row, an unreadable ledger, and an admin deactivation landing between the awaits of confirm.
// ---------------------------------------------------------------------------------------------------------------------------------------
describe('the block is not lifted by the merchant, fails closed, and survives an interleaved deactivation', () => {
  const STORE = '00000000-0000-4000-8000-000000000001';
  const row = (op: string) => ({ provider: 'kashier', sourceStoreId: STORE, op });
  const deactivate = () =>
    request(app)
      .post(`/admin/provider-activation/${STORE}/kashier/deactivate`)
      .set('x-role', 'super_admin')
      .send({ note: 'chargeback abuse' });
  const fresh = () => {
    const s = m.state;
    s.row = { ...s.row!, isEnabled: false, connectionTest: null };
    s.requests = [];
    s.ledger = [];
    s.kv.clear();
    s.hook = null;
    s.calls = 0;
    s.ledgerReadFails = false;
    s.offFails = false;
    s.offCalls = 0;
  };

  it('activated_self never clears a block; only activated_admin and unblocked do', async () => {
    m.state.ledger = [row('activation.deactivated'), row('activation.activated_self')];
    const stuck = await preview();
    expect(stuck.status).toBe(409);
    expect(stuck.body.error.code).toBe('PROVIDER_BLOCKED');
    for (const lifter of ['activation.unblocked', 'activation.activated_admin']) {
      m.state.ledger = [
        row('activation.deactivated'),
        row(lifter),
        row('activation.activated_self'),
      ];
      expect((await preview()).body.data.outcome, lifter).toBe('ready');
    }
    // a store with no block rows at all, or only its own activations, is not blocked
    m.state.ledger = [row('activation.activated_self')];
    expect((await preview()).body.data.outcome).toBe('ready');
  });

  it('an unreadable ledger refuses to turn on (503, nothing enabled) but never stops turning off', async () => {
    const token = (await preview()).body.data.confirmToken;
    m.state.ledgerReadFails = true;
    const refused = await confirm(token);
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('PROVIDER_STATE_UNAVAILABLE');
    expect(m.state.row!.isEnabled).toBe(false);
    m.state.ledgerReadFails = false;
    expect(
      (await confirm((await preview()).body.data.confirmToken, 'attempt-aaaaaaaa')).status
    ).toBe(200);
    expect(m.state.row!.isEnabled).toBe(true);
    m.state.ledgerReadFails = true; // the deactivate's own off write must not read the ledger
    expect((await deactivate()).status).toBe(200);
    expect(m.state.row!.isEnabled).toBe(false);
  });

  it('an admin deactivation landing at EVERY awaited store call of confirm never leaves the provider on while blocked', async () => {
    // dry run: how many awaited store calls does a confirm make?
    fresh();
    const dryToken = (await preview()).body.data.confirmToken;
    m.state.calls = 0;
    expect((await confirm(dryToken)).status).toBe(200);
    const total = m.state.calls;
    expect(total).toBeGreaterThan(6);
    const seen: string[] = [];
    for (let at = 1; at <= total; at++) {
      fresh();
      const token = (await preview()).body.data.confirmToken;
      m.state.calls = 0;
      let adminStatus = 0;
      m.state.hook = {
        at,
        seen: 0,
        ran: false,
        fn: async () => {
          adminStatus = (await deactivate()).status;
        },
      };
      const res = await confirm(token, `attempt-point${at}`);
      const blocked = m.state.ledger.some(l => l.op === 'activation.deactivated');
      // the invariant: never ON while blocked
      expect(blocked && m.state.row!.isEnabled, `point ${at}: on while blocked`).toBe(false);
      if (blocked) {
        // the deactivation took effect: the request is not left activated, and a merchant's own row never sits as the newest block decision
        expect(adminStatus, `point ${at}`).toBe(200);
        expect(m.state.row!.isEnabled).toBe(false);
        expect([200, 409], `point ${at}: ${JSON.stringify(res.body)}`).toContain(res.status);
        if (res.status === 409) expect(res.body.error.code).toBe('PROVIDER_BLOCKED');
        seen.push(`${at}:${res.status}`);
      } else {
        // the deactivation had nothing to turn off yet (409 NOT_ACTIVE, no block written): the activation stands
        expect(adminStatus, `point ${at}`).toBe(409);
        expect(res.status, `point ${at}`).toBe(200);
        expect(m.state.row!.isEnabled).toBe(true);
      }
    }
    // some points were refused by the post-enable re-checks (the interesting ones), not all passed by luck
    expect(seen.some(x => x.endsWith(':409'))).toBe(true);
  });

  it("an admin deactivation landing at confirm's LAST re-check (after the activated_self row) still answers 409, never 'activated'", async () => {
    fresh();
    const token = (await preview()).body.data.confirmToken;
    // reads of the ledger in a confirm: block check, "ever before", the writer's two checks, the re-check before the row, then the last = the 6th
    let ran = false;
    m.state.hook = {
      at: 6,
      seen: 0,
      ran: false,
      label: 'ledger.read',
      fn: async () => {
        ran = true;
        expect((await deactivate()).status).toBe(200);
      },
    };
    const res = await confirm(token, 'attempt-last-recheck');
    expect(ran, 'the deactivation must have landed at the last re-check').toBe(true);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('PROVIDER_BLOCKED');
    expect(m.state.row!.isEnabled).toBe(false);
    expect(m.state.requests.every(r => r.status !== 'activated')).toBe(true);
  });

  it("an admin deactivation landing right before the re-check ahead of confirm's ledger row refuses the confirm: no activated_self row, no activated request", async () => {
    fresh();
    const token = (await preview()).body.data.confirmToken;
    // reads of the ledger in a confirm: block check, "ever before", the writer's two checks, then the re-check before the row = the 5th
    let ran = false;
    m.state.hook = {
      at: 5,
      seen: 0,
      ran: false,
      label: 'ledger.read',
      fn: async () => {
        ran = true;
        expect((await deactivate()).status).toBe(200);
      },
    };
    const res = await confirm(token, 'attempt-recheck');
    expect(ran, 'the deactivation must have landed at the final re-check').toBe(true);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('PROVIDER_BLOCKED');
    expect(m.state.row!.isEnabled).toBe(false);
    expect(m.state.ledger.map(l => l.op)).not.toContain('activation.activated_self');
    expect(m.state.requests.every(r => r.status !== 'activated')).toBe(true);
  });

  it('a deactivation whose first read saw the provider off still switches it off when a confirm enabled it before the block row landed', async () => {
    fresh();
    // an activated request is still open (so the deactivate has something to close) while the provider is off
    m.state.requests = [
      {
        id: 'req-open',
        status: 'activated',
        provider: 'kashier',
        storeId: STORE,
        requestedAt: new Date(),
      },
    ];
    const token = (await preview()).body.data.confirmToken;
    m.state.hook = {
      at: 1,
      seen: 0,
      ran: false,
      label: 'ledger.create:activation.deactivated', // the block row is about to be appended: a whole confirm runs first
      fn: async () => {
        const r = await confirm(token, 'attempt-between');
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(m.state.row!.isEnabled).toBe(true);
      },
    };
    const res = await deactivate();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(m.state.ledger.some(l => l.op === 'activation.deactivated')).toBe(true);
    expect(m.state.row!.isEnabled).toBe(false);
  });
});
