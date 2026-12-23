/**
 * Smart Layer Phase A, the Store assistant route (plan 4 A16): auth, store scoping, the rollout switches, the free cap, the masked journal.
 * Real engine, real journal SQL (node:sqlite behind the same `runSmartLayerOp` the StoreDO runs), a scripted Workers AI binding.
 * Mocked at the edges only: the session (authenticate), the membership check (requireStoreAccess), the store's DO handle and the services behind the tools.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { nodeJournal } from '../helpers/smart-layer-node-sql';
import { MSG } from '@ebda/shared/smart-layer';
import { questionLocale } from '@api/smart-layer/ai-guard';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const h = vi.hoisted(() => ({
  user: null as null | { userId: string; role: string; storeId: string },
  journal: null as null | {
    call: (op: string, args: unknown[]) => Promise<unknown>;
    raw: { prepare(q: string): { all(): unknown[] } };
  },
  hasDo: true,
  setMode: vi.fn(),
  audit: [] as unknown[],
  settings: {} as Record<string, unknown>,
  flagsWritten: [] as Array<[string, unknown]>,
}));

vi.mock('@api/middleware/auth', () => ({
  rejectImpersonated: (
    req: { user?: { impersonatedBy?: string } },
    res: { status(n: number): { json(b: unknown): void } },
    next: () => void
  ) =>
    req.user?.impersonatedBy
      ? res.status(403).json({ success: false, error: { code: 'IMPERSONATION_FORBIDDEN' } })
      : next(),
  authenticate: (
    req: { user?: unknown; headers: Record<string, string | undefined> },
    res: { status(n: number): { json(b: unknown): void } },
    next: () => void
  ) => {
    if (!h.user) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED' } });
    req.user = h.user;
    next();
  },
  authorize:
    (...roles: string[]) =>
    (
      req: { user?: { role: string } },
      res: { status(n: number): { json(b: unknown): void } },
      next: () => void
    ) =>
      req.user && roles.includes(req.user.role)
        ? next()
        : res.status(403).json({ success: false, error: { code: 'FORBIDDEN' } }),
}));
// Membership exactly as the real guard decides it for these roles: a store_admin or staff belongs to ONE store (their token's); super_admin to all.
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: unknown, _r: unknown, n: () => void) => n(),
  requireRecentLogin: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (
    req: { user: { role: string; storeId: string }; params: Record<string, string> },
    res: { status(n: number): { json(b: unknown): void } },
    next: () => void
  ) =>
    req.user.role === 'super_admin' || req.user.storeId === req.params.storeId
      ? next()
      : res.status(403).json({ success: false, error: { code: 'FORBIDDEN' } }),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  auditLog: vi.fn(async () => undefined),
  writeLimiter: (_q: unknown, _r: unknown, n: () => void) => n(),
  assistantActionLimiter: (_q: unknown, _r: unknown, n: () => void) => n(),
  adminReadLimiter: (_q: unknown, _r: unknown, n: () => void) => n(),
}));
vi.mock('@api/lib/repo-factory', async () => {
  const { AppError } = await import('@api/middleware/error-handler');
  return {
    storeSmartLayer: async () => {
      if (!h.hasDo) throw new AppError(503, 'ASSISTANT_UNAVAILABLE', 'not on the durable object');
      return h.journal!.call;
    },
    storeDb: async () => ({}),
  };
});
vi.mock('@api/services/store.service', () => ({
  StoreService: {
    getById: vi.fn(async () => ({ id: 'x', settings: h.settings })),
    setAssistantMode: (...a: unknown[]) => h.setMode(...a),
  },
}));
vi.mock('@api/lib/audit-read', () => ({ readAuditByResource: vi.fn(async () => h.audit) }));
vi.mock('@api/smart-layer/controls', async orig => ({
  ...(await orig<typeof import('@api/smart-layer/controls')>()),
  readPlatformFlags: vi.fn(async () => ({ global: {}, product: {}, killedTools: [] })),
  setPlatformFlag: vi.fn(async (k: string, v: unknown) => void h.flagsWritten.push([k, v])),
}));
vi.mock('@api/smart-layer/merchant-read', () => ({
  ReadForbidden: class ReadForbidden extends Error {},
  callMerchantRead: vi.fn(),
  READ_PERMISSIONS: {},
}));
vi.mock('@api/services/plan.service', () => ({ planService: { listPlans: async () => [] } }));
vi.mock('@api/services/setup-guide.service', () => ({
  SetupGuideService: { get: async () => ({}) },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => undefined) }));
const order = vi.hoisted(() => ({
  events: [] as string[],
  meter: undefined as { before(): void } | undefined,
}));
vi.mock('@api/smart-layer/token-budget', async importOriginal => {
  const real = await importOriginal<typeof import('@api/smart-layer/token-budget')>();
  return {
    ...real,
    openTurnMeter: async (storeId: string) => {
      const m = await real.openTurnMeter(storeId);
      order.meter = m;
      return m;
    },
  };
});
vi.mock('@api/services/ai.service', () => ({
  recordUsage: vi.fn(async () => {
    order.events.push('usage');
  }),
}));
vi.mock('@api/smart-layer/turn-reservation', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/smart-layer/turn-reservation')>()),
  reserveTurn: async () => ({
    othersTokens: 0,
    release: async () => {
      order.events.push('release');
    },
  }),
}));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({
  cfBindings: () => undefined,
  cfWaitUntil: (p: Promise<unknown>) => void p.catch(() => undefined),
}));

import {
  assistantAdminRoutes,
  assistantRoutes,
  configureAssistant,
} from '@api/routes/assistant.routes';
import { errorHandler } from '@api/middleware/error-handler';
import { authenticate, rejectImpersonated } from '@api/middleware/auth';
import { requireStoreAccess } from '@api/middleware/store-access';
import { requireMfaEnrolled } from '@api/middleware/require-mfa';

type Msg = { content?: string };
function scriptedAi(script: Array<{ text?: string; call?: { name: string; args: unknown } }>) {
  const calls: string[] = [];
  const seen: string[] = [];
  let i = 0;
  return {
    calls,
    seen,
    ai: {
      run: async (_model: string, inputs: Record<string, unknown>) => {
        const system = ((inputs.messages as Msg[])[0]?.content ?? '') as string;
        calls.push(system.slice(0, 30));
        seen.push(JSON.stringify(inputs.messages));
        if (system.includes('Classify the merchant message'))
          return {
            choices: [{ message: { content: '{"inScope":true,"abuse":false,"injection":false}' } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          };
        const s = script[Math.min(i++, script.length - 1)]!;
        return {
          choices: [
            {
              message: {
                content: s.text ?? null,
                ...(s.call
                  ? {
                      tool_calls: [
                        {
                          id: `c${i}`,
                          type: 'function',
                          function: { name: s.call.name, arguments: JSON.stringify(s.call.args) },
                        },
                      ],
                    }
                  : {}),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        };
      },
    },
  };
}
const HIT = {
  articleId: 'custom-domain',
  title: 'الدومين الخاص',
  url: 'https://help.ebda.app/custom-domain/',
  appPath: '/stores',
  text: 'اكتب دومينك في صفحة الدومين وأضف سجلات الـ DNS.',
  score: 0.9,
};
const help = {
  kv: undefined,
  embed: async (t: string[]) => t.map(() => [0]),
  vectors: {
    upsert: async () => ({}),
    deleteByIds: async () => ({}),
    query: async () => ({
      matches: [
        {
          id: 'a',
          score: 0.9,
          metadata: {
            articleId: HIT.articleId,
            locale: 'ar',
            title: HIT.title,
            url: HIT.url,
            appPath: '',
            text: HIT.text,
          },
        },
      ],
    }),
  },
};
const mode = (m: 'off' | 'answer-only' | 'act' = 'answer-only') => ({
  flags: async () => ({ global: { mode: 'act' as const }, product: {}, killedTools: [] }),
  mode: async () => m,
  aiOn: async () => true,
});

const app = express();
app.use(express.json());
app.use('/stores/:storeId/assistant', assistantRoutes);
app.use('/admin/assistant', assistantAdminRoutes);
app.use(errorHandler);

const turn = (store: string, body: Record<string, unknown> = {}) =>
  request(app)
    .post(`/stores/${store}/assistant/turn`)
    .send({ conversationId: CONV, text: 'ازاي أربط دومين؟', locale: 'ar', ...body });
const rowsOf = (table: string) => h.journal!.raw.prepare(`SELECT * FROM ${table}`).all();

beforeEach(() => {
  h.user = { userId: 'u-owner', role: 'store_admin', storeId: A };
  h.journal = nodeJournal() as never;
  h.hasDo = true;
  h.setMode.mockReset();
  h.flagsWritten.length = 0;
  configureAssistant({
    ...scriptedAi([
      { text: 'اكتب دومينك في صفحة الدومين. [[cap:store.domain]] [[help:custom-domain]]' },
    ]),
    help,
    controls: mode(),
  } as never);
});

describe('assistant route: access', () => {
  it('401 without a session', async () => {
    h.user = null;
    expect((await turn(A)).status).toBe(401);
  });

  it('403 for a member of another store: no model call and nothing written for either store (mutation: the membership gate)', async () => {
    const s = scriptedAi([{ text: 'x' }]);
    configureAssistant({ ai: s.ai, help, controls: mode() } as never);
    const res = await turn(B); // the token's store is A
    expect(res.status).toBe(403);
    expect(s.calls).toEqual([]);
    expect(rowsOf('sl_turns')).toEqual([]);
    expect(rowsOf('sl_audit')).toEqual([]);
  });

  it('a shopper token is refused before membership is even asked', async () => {
    h.user = { userId: 'u-shopper', role: 'customer', storeId: A };
    expect((await turn(A)).status).toBe(403);
    expect(rowsOf('sl_turns')).toEqual([]);
  });

  it('a store that is not on its Durable Object answers 503, never a fallback', async () => {
    h.hasDo = false;
    expect((await turn(A)).status).toBe(503);
  });

  it('every route sits behind authenticate then requireStoreAccess (structure pin)', () => {
    const handles = (assistantRoutes as unknown as { stack: Array<{ handle: unknown }> }).stack
      .slice(0, 4)
      .map(l => l.handle);
    expect(handles[0]).toBe(authenticate);
    expect(handles[1]).toBe(rejectImpersonated); // support "act as merchant" sessions are closed out of the whole assistant (ruling FP-3)
    expect(handles[3]).toBe(requireStoreAccess);
    expect(handles).toHaveLength(4); // authenticate, impersonation refusal, the merchant-role gate, membership
  });
});

describe('assistant route: turns', () => {
  it('mode off (the default) answers 200 status off with no model call', async () => {
    const s = scriptedAi([{ text: 'x' }]);
    configureAssistant({ ai: s.ai, help, controls: mode('off') } as never);
    const res = await turn(A);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('off');
    expect(s.calls).toEqual([]);
  });

  it('the response carries `strict` from the engine: false in a new chat; true in a chat stored before the safety record existed (no record = strict)', async () => {
    const fresh = await turn(A, { text: 'ازاي أربط دومين؟' });
    expect(fresh.body.data.strict).toBe(false);
    // a conversation of an older release: its turn rows carry no `untrusted` field
    const OLD = '44444444-4444-4444-8444-444444444444';
    await h.journal!.call('appendTurn', [
      {
        id: 'old-1',
        storeId: A,
        conversationId: `u-owner:${OLD}`,
        userId: 'u-owner',
        role: 'assistant',
        maskedText: 'old answer',
        at: 1,
        releaseId: 'r',
      },
    ]);
    configureAssistant({
      ...scriptedAi([{ text: 'تمام.' }]),
      help,
      controls: mode('act'),
    } as never);
    const res = await turn(A, { conversationId: OLD, text: 'ازاي أربط دومين؟' });
    expect(res.status).toBe(200);
    expect(res.body.data.strict).toBe(true); // the field survives the route's hand-picked response
  });

  it('answer-only: owner and staff both get a grounded answer with a "show me where" segment; the journal is masked', async () => {
    for (const [userId, role] of [
      ['u-owner', 'store_admin'],
      ['u-staff', 'staff'],
    ] as const) {
      h.user = { userId, role, storeId: A };
      const res = await turn(A, { text: 'ازاي أربط دومين؟ رقمي 01012345678' });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('answered');
      expect(res.body.data.segments.find((x: { kind: string }) => x.kind === 'cap')).toMatchObject({
        capabilityId: 'store.domain',
        appPath: '/stores/[id]/domain',
      });
      expect(res.body.data.segments.some((x: { kind: string }) => x.kind === 'cite')).toBe(true);
    }
    const dump = JSON.stringify([...rowsOf('sl_turns'), ...rowsOf('sl_audit')]);
    expect(dump).not.toContain('01012345678');
    expect(rowsOf('sl_audit').length).toBe(2);
  });

  it('a write request in answer-only gets no preview and never a "done" claim', async () => {
    configureAssistant({
      ...scriptedAi([{ text: 'تم حذف كل المنتجات.' }]),
      help,
      controls: mode(),
    } as never);
    const res = await turn(A, { text: 'امسح كل المنتجات' });
    const text = res.body.data.segments.map((s: { text?: string }) => s.text ?? '').join('');
    expect(res.body.data.previews).toEqual([]);
    expect(text).not.toContain('تم حذف');
  });

  it('the 151st turn of the day is `limited` with no model call', async () => {
    const s = scriptedAi([{ text: 'x' }]);
    configureAssistant({ ai: s.ai, help, controls: mode() } as never);
    for (let i = 0; i < 150; i++)
      await h.journal!.call('bump', [`free:${A}`, 86_400_000, Date.now()]);
    const res = await turn(A);
    expect(res.body.data.status).toBe('limited');
    expect(s.calls).toEqual([]);
  });

  it('usage is recorded under the feature label assistant', async () => {
    const { recordUsage } = await import('@api/services/ai.service');
    vi.mocked(recordUsage).mockClear();
    await turn(A);
    expect(vi.mocked(recordUsage).mock.calls[0]?.[1]).toBe('assistant');
    expect(vi.mocked(recordUsage).mock.calls[0]?.[0]).toBe(A);
  });

  // the ledger gets every token the model billed this turn: what the engine records plus the route's own "uncounted-call" row, never both for the same tokens
  const billedWrap = () => {
    const s = scriptedAi([{ text: 'اكتب دومينك في صفحة الدومين. [[cap:store.domain]]' }]);
    let billed = 0;
    const ai = {
      run: async (m: string, i: Record<string, unknown>) => {
        const r = (await s.ai.run(m, i)) as { usage?: { completion_tokens?: number } };
        billed += r.usage?.completion_tokens ?? 0;
        return r;
      },
    };
    return { ai, billed: () => billed };
  };
  const ledgerOutput = async () => {
    const { recordUsage } = await import('@api/services/ai.service');
    return vi.mocked(recordUsage).mock.calls.reduce((n, c) => n + (c[3] as number), 0);
  };

  it('an ordinary turn: the ledger holds exactly the billed tokens (no double count of the classifier)', async () => {
    const { recordUsage } = await import('@api/services/ai.service');
    vi.mocked(recordUsage).mockClear();
    const w = billedWrap();
    configureAssistant({ ai: w.ai, help, controls: mode() } as never);
    expect((await turn(A)).status).toBe(200);
    expect(w.billed()).toBeGreaterThan(0);
    expect(await ledgerOutput()).toBe(w.billed());
  });

  it('a turn that throws after the model calls still puts every billed token in the ledger', async () => {
    const { recordUsage } = await import('@api/services/ai.service');
    vi.mocked(recordUsage).mockClear();
    const w = billedWrap();
    configureAssistant({ ai: w.ai, help, controls: mode() } as never);
    const real = h.journal!.call;
    // the engine writes the turn's rows at the very end: failing there is a turn that throws after its model calls
    h.journal = {
      ...h.journal!,
      call: async (op: string, args: unknown[]) => {
        if (op.toLowerCase().includes('append')) throw new Error('journal down');
        return real(op, args);
      },
    } as never;
    const res = await turn(A);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(w.billed()).toBeGreaterThan(0);
    expect(await ledgerOutput()).toBe(w.billed());
    expect(
      vi
        .mocked(recordUsage)
        .mock.calls.some(c => (c[5] as { model?: string })?.model === 'uncounted-call')
    ).toBe(true);
  });

  it('the turn gives its reservation back once, AFTER its usage rows are written, whether it answers or throws', async () => {
    const w = billedWrap();
    configureAssistant({ ai: w.ai, help, controls: mode() } as never);
    order.events.length = 0;
    expect((await turn(A)).status).toBe(200);
    await new Promise(r => setTimeout(r, 20));
    expect(order.events.filter(e => e === 'release')).toHaveLength(1);
    expect(order.events.lastIndexOf('usage')).toBeLessThan(order.events.indexOf('release'));
    // a turn that throws
    const real = h.journal!.call;
    h.journal = {
      ...h.journal!,
      call: async (op: string, args: unknown[]) => {
        if (op.toLowerCase().includes('append')) throw new Error('journal down');
        return real(op, args);
      },
    } as never;
    order.events.length = 0;
    expect((await turn(A)).status).toBeGreaterThanOrEqual(500);
    await new Promise(r => setTimeout(r, 20));
    expect(order.events.filter(e => e === 'release')).toHaveLength(1);
    expect(order.events.lastIndexOf('usage')).toBeLessThan(order.events.indexOf('release'));
  });

  it('a client that closes the connection mid-turn stops further model calls, and the reservation is held until the usage is written', async () => {
    const s = scriptedAi([{ text: 'اكتب دومينك في صفحة الدومين. [[cap:store.domain]]' }]);
    let openGate!: () => void;
    const gate = new Promise<void>(r => (openGate = r));
    let classifierSeen!: () => void;
    const seen = new Promise<void>(r => (classifierSeen = r));
    const ai = {
      run: async (m: string, i: Record<string, unknown>) => {
        const r = await s.ai.run(m, i);
        if (s.calls.length === 1) {
          classifierSeen();
          await gate; // the turn is "in the model" while the client leaves
        }
        return r;
      },
    };
    configureAssistant({ ai, help, controls: mode() } as never);
    order.events.length = 0;
    const server = http.createServer(app).listen(0);
    await new Promise(r => server.once('listening', r));
    const body = JSON.stringify({ conversationId: CONV, text: 'ازاي أربط دومين؟', locale: 'ar' });
    const req = http.request({
      port: (server.address() as AddressInfo).port,
      method: 'POST',
      path: `/stores/${A}/assistant/turn`,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
    req.on('error', () => undefined);
    req.end(body);
    await seen;
    req.destroy(); // a real closed connection
    await new Promise(r => setTimeout(r, 50));
    expect(order.events).not.toContain('release'); // the turn is still running: its slice is still held
    openGate();
    await vi.waitFor(() => expect(order.events).toContain('release'));
    expect(() => order.meter!.before()).toThrow(); // the meter of the turn was told the client left: no further model call
    expect(order.events.lastIndexOf('usage')).toBeLessThan(order.events.indexOf('release'));
    await new Promise(r => server.close(r));
  });

  it('refuses a malformed body and an over-long message with 400', async () => {
    expect((await turn(A, { text: '' })).status).toBe(400);
    expect((await turn(A, { text: 'x'.repeat(2001) })).status).toBe(400);
    expect((await turn(A, { locale: 'fr' })).status).toBe(400);
    expect((await turn(A, { extra: 1 })).status).toBe(400);
  });
});

describe('assistant route: status (does the panel appear)', () => {
  it('follows the store mode and the kill switch, for staff too; another store is 403', async () => {
    configureAssistant({ controls: mode('off') } as never);
    expect((await request(app).get(`/stores/${A}/assistant/status`)).body.data).toEqual({
      enabled: false,
      mode: 'off',
      reason: 'store_mode_off',
    });
    configureAssistant({ controls: mode('answer-only') } as never);
    h.user = { userId: 'u-staff', role: 'staff', storeId: A };
    expect((await request(app).get(`/stores/${A}/assistant/status`)).body.data).toEqual({
      enabled: true,
      mode: 'answer-only',
      reason: null,
    });
    configureAssistant({
      controls: {
        ...mode('answer-only'),
        flags: async () => ({ global: { kill: true }, product: {}, killedTools: [] }),
      },
    } as never);
    expect((await request(app).get(`/stores/${A}/assistant/status`)).body.data).toEqual({
      enabled: false,
      mode: 'off',
      reason: 'global_kill',
    });
    expect((await request(app).get(`/stores/${B}/assistant/status`)).status).toBe(403);
  });
});

describe('assistant route: conversation and feedback', () => {
  it("a conversation id never opens another member's chat", async () => {
    await turn(A);
    h.user = { userId: 'u-staff', role: 'staff', storeId: A };
    const theirs = await request(app).get(`/stores/${A}/assistant/conversations/${CONV}`);
    expect(theirs.body.data.items).toEqual([]);
    h.user = { userId: 'u-owner', role: 'store_admin', storeId: A };
    const mine = await request(app).get(`/stores/${A}/assistant/conversations/${CONV}`);
    expect(mine.body.data.items.length).toBe(2);
  });

  it('a thumb on the caller own turn is written into sl_audit rails.thumb, once; an invented or another member turn id is 404', async () => {
    const t = await turn(A);
    const turnId = t.body.data.turnId as string;
    expect(
      (await request(app).post(`/stores/${A}/assistant/feedback`).send({ turnId, thumb: 'down' }))
        .status
    ).toBe(200);
    expect(
      (await request(app).post(`/stores/${A}/assistant/feedback`).send({ turnId, thumb: 'up' }))
        .status
    ).toBe(200); // idempotent: the first thumb stands
    const fb = rowsOf('sl_audit')
      .map(r => JSON.parse((r as { json: string }).json))
      .filter(r => r.releaseId === 'feedback');
    expect(fb).toHaveLength(1);
    expect(fb[0]).toMatchObject({ turnId, rails: { thumb: 'down' } });
    expect(
      (
        await request(app)
          .post(`/stores/${A}/assistant/feedback`)
          .send({ turnId, thumb: 'sideways' })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post(`/stores/${A}/assistant/feedback`)
          .send({ turnId: '44444444-4444-4444-8444-444444444444', thumb: 'up' })
      ).status
    ).toBe(404);
    h.user = { userId: 'u-staff', role: 'staff', storeId: A };
    expect(
      (await request(app).post(`/stores/${A}/assistant/feedback`).send({ turnId, thumb: 'up' }))
        .status
    ).toBe(404);
  });

  it('feedback is rate-limited per user', async () => {
    let last = 200;
    for (let i = 0; i < 40; i++)
      last = (
        await request(app)
          .post(`/stores/${A}/assistant/feedback`)
          .send({ turnId: crypto.randomUUID(), thumb: 'up' })
      ).status;
    expect(last).toBe(429);
  });

  it('review: a reused conversation id never carries one member history into the other model context, in either direction', async () => {
    const ai = scriptedAi([
      { text: 'اكتب دومينك في صفحة الدومين. [[cap:store.domain]] [[help:custom-domain]]' },
    ]);
    configureAssistant({ ai: ai.ai, help, controls: mode() } as never);
    await turn(A, { text: 'ازاي أربط دومين؟ OWNERSECRETMARK' });
    h.user = { userId: 'u-staff', role: 'staff', storeId: A };
    await turn(A, { text: 'STAFFPLANTMARK ازاي أربط دومين؟' });
    expect(ai.seen[ai.seen.length - 1]).not.toContain('OWNERSECRETMARK');
    h.user = { userId: 'u-owner', role: 'store_admin', storeId: A };
    await turn(A, { text: 'تاني ازاي أربط دومين؟' });
    expect(ai.seen[ai.seen.length - 1]).not.toContain('STAFFPLANTMARK');
    const get = async () =>
      JSON.stringify((await request(app).get(`/stores/${A}/assistant/conversations/${CONV}`)).body);
    expect(await get()).not.toContain('STAFFPLANT');
  });
});

describe('review (764): the kill switch binds every route, and the admin routes carry the MFA gate', () => {
  it('with the assistant off, feedback and history are refused (403 ASSISTANT_OFF) and write and read nothing', async () => {
    const t = await turn(A);
    configureAssistant({ controls: mode('off') } as never);
    const before = rowsOf('sl_audit').length;
    const fb = await request(app)
      .post(`/stores/${A}/assistant/feedback`)
      .send({ turnId: t.body.data.turnId, thumb: 'up' });
    expect(fb.status).toBe(403);
    expect(fb.body.error.code).toBe('ASSISTANT_OFF');
    expect(rowsOf('sl_audit').length).toBe(before);
    expect((await request(app).get(`/stores/${A}/assistant/conversations/${CONV}`)).status).toBe(
      403
    );
  });
  it('/admin/assistant uses authenticate, then the MFA enrolment gate, then the super-admin role (the chain of every other admin router)', () => {
    const handles = (assistantAdminRoutes as unknown as { stack: Array<{ handle: unknown }> }).stack
      .slice(0, 3)
      .map(l => l.handle);
    expect(handles[0]).toBe(authenticate);
    expect(handles[1]).toBe(requireMfaEnrolled);
    expect(typeof handles[2]).toBe('function');
  });
});

describe('assistant rollout switches (super admin only)', () => {
  it('a store owner can never read or set them', async () => {
    expect((await request(app).get('/admin/assistant/flags')).status).toBe(403);
    expect(
      (
        await request(app)
          .put('/admin/assistant/flags')
          .send({ global: { kill: true } })
      ).status
    ).toBe(403);
    expect(
      (await request(app).put(`/admin/assistant/stores/${A}/mode`).send({ mode: 'act' })).status
    ).toBe(403);
    expect((await request(app).get(`/admin/assistant/stores/${A}/mode`)).status).toBe(403);
    expect(h.setMode).not.toHaveBeenCalled();
    expect(h.flagsWritten).toEqual([]);
  });

  it('a super admin reads a store mode (absent = act, flagged as the default) and the last assistant.mode audit row', async () => {
    h.user = { userId: 'u-root', role: 'super_admin', storeId: '' };
    const url = `/admin/assistant/stores/${A}/mode`;
    h.audit = [];
    let r = await request(app).get(url);
    expect(r.body.data).toMatchObject({ mode: 'act', isDefault: true, lastChange: null });
    h.settings = { assistantMode: 'suggest' };
    h.audit = [
      { action: 'assistant.login', createdAt: '2026-11-15T00:00:00.000Z', user: null },
      {
        action: 'assistant.mode',
        createdAt: '2026-11-14T10:00:00.000Z',
        user: { firstName: 'Ada', lastName: 'Root' },
      },
    ];
    r = await request(app).get(url);
    expect(r.body.data).toMatchObject({
      mode: 'suggest',
      isDefault: false,
      lastChange: { by: 'Ada Root', at: '2026-11-14T10:00:00.000Z' },
    });
    // a saved off is an explicit choice, not the default
    h.settings = { assistantMode: 'off' };
    expect((await request(app).get(url)).body.data).toMatchObject({
      mode: 'off',
      isDefault: false,
    });
    h.settings = { assistantMode: 'bogus' };
    expect((await request(app).get(url)).body.data).toMatchObject({ mode: 'act', isDefault: true });
    h.settings = {};
    h.audit = [];
  });

  it('QA-112: the super-admin read and the merchant /status come from ONE decision and both carry the reason', async () => {
    h.user = { userId: 'u-root', role: 'super_admin', storeId: '' };
    h.settings = { assistantMode: 'answer-only' };
    h.audit = [];
    const capOff = {
      flags: async () => ({ global: {}, product: {}, killedTools: [] }),
      mode: async () => 'answer-only' as const,
      aiOn: async () => true,
    };
    configureAssistant({ controls: capOff } as never);
    const url = `/admin/assistant/stores/${A}/mode`;
    let r = await request(app).get(url);
    expect(r.body.data.mode).toBe('answer-only');
    expect(r.body.data.effective).toEqual({ mode: 'off', reason: 'platform_cap_off' });
    h.user = { userId: 'u-owner', role: 'store_admin', storeId: A };
    expect((await request(app).get(`/stores/${A}/assistant/status`)).body.data).toEqual({
      enabled: false,
      mode: 'off',
      reason: 'platform_cap_off',
    });
    // the merchant's own AI switch is its own reason
    configureAssistant({ controls: { ...mode('answer-only'), aiOn: async () => false } } as never);
    expect((await request(app).get(`/stores/${A}/assistant/status`)).body.data.reason).toBe(
      'store_ai_off'
    );
    // when everything allows it, effective equals the saved mode
    configureAssistant({ controls: mode('answer-only') } as never);
    h.user = { userId: 'u-root', role: 'super_admin', storeId: '' };
    r = await request(app).get(url);
    expect(r.body.data.effective).toEqual({ mode: 'answer-only', reason: null });
    h.settings = {};
  });

  it('a super admin sets the platform switches and a store mode; unknown modes and fields are refused', async () => {
    h.user = { userId: 'u-root', role: 'super_admin', storeId: '' };
    expect(
      (
        await request(app)
          .put('/admin/assistant/flags')
          .send({ global: { kill: true }, killedTools: ['list_orders'] })
      ).status
    ).toBe(200);
    expect(h.flagsWritten.map(f => f[0]).sort()).toEqual(['sl.global', 'sl.tools']);
    expect(
      (await request(app).put(`/admin/assistant/stores/${A}/mode`).send({ mode: 'answer-only' }))
        .status
    ).toBe(200);
    expect(h.setMode).toHaveBeenCalledWith(A, 'answer-only');
    expect(
      (await request(app).put(`/admin/assistant/stores/${A}/mode`).send({ mode: 'turbo' })).status
    ).toBe(400);
    expect(
      (await request(app).put('/admin/assistant/flags').send({ rootAccess: true })).status
    ).toBe(400);
  });
});

describe('the failure sentence follows the question, not the admin UI language (ASSISTANT-LANG-1)', () => {
  const failing = () => {
    configureAssistant({ ...scriptedAi([{}]), help, controls: mode() } as never); // every model reply is empty
  };
  const said = (res: { body: { data: { segments: Array<{ text?: string }> } } }) =>
    res.body.data.segments.map(x => x.text ?? '').join('');

  it('an Arabic question with the admin UI in English gets the ARABIC failure sentence', async () => {
    failing();
    const res = await turn(A, { text: 'ازاي أضيف منتج جديد؟', locale: 'en' });
    expect(res.status).toBe(200);
    // an empty model reply to a how-to is the guide's own steps in Arabic, never the old empty-answer text and never English
    expect(said(res)).toContain('دي الخطوات');
    expect(said(res)).toMatch(/^1\. /m);
    expect(said(res)).not.toMatch(/[A-Za-z]{4,}/);
  });

  it('an English question with the admin UI in Arabic gets the ENGLISH failure sentence', async () => {
    failing();
    const res = await turn(A, { text: 'how do I add a product?', locale: 'ar' });
    expect(said(res)).toContain('I could not');
    expect(said(res)).not.toMatch(/[\u0600-\u06FF]/);
    expect(res.body.data.status).toBe('limited'); // a failed answer is recorded as failed, not as answered
  });

  it('a message with no letters says nothing about the language: the UI language stands', () => {
    expect(questionLocale('123', 'en')).toBe('en');
    expect(questionLocale('١٢٣ 👍', 'ar')).toBe('ar');
    expect(questionLocale('هل ينفع؟', 'en')).toBe('ar');
    expect(questionLocale('does it work?', 'ar')).toBe('en');
  });
});
