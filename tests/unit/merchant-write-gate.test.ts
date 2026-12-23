/**
 * Gate chain every merchant-MCP WRITE tool goes through (merchant-write.ts), proven WITHOUT a database: a throwaway tool is registered
 * through the real `registerMerchantWriteTool` + the real decision engine (agent-change/engine.ts), with the journal, the limits and the
 * store reads replaced by in-memory stand-ins, and its handler is called directly. Covers:
 *   permitted write · wrong-store key (403) · foreign target (403, no oracle) · disabled plan refused · store toggle off refused ·
 *   RBAC refused · audit row actor=mcp · audit failure FAILS CLOSED · journal failure FAILS CLOSED ·
 *   a destructive call never runs, whatever it carries (a token is not an approval).
 * The real store (a Durable Object journal, undo, approval, the key dying) is proven on workerd in workers-test/merchant-mcp-do.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod/v3';

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(),
  settings: vi.fn(),
  insertAuditLog: vi.fn(),
  auditLog: vi.fn(),
  putApplied: vi.fn(),
  putRequest: vi.fn(),
  bump: vi.fn(),
}));

vi.mock('@api/config', () => ({
  config: { encryptionKey: 'test-encryption-key-0123456789abcdef' },
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@ebda/database', () => ({
  runInTenantContext: async (_id: string, fn: () => unknown) => fn(),
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: m.settings } }),
}));
vi.mock('@api/lib/definer', () => ({
  insertAuditLog: m.insertAuditLog,
  getUserState: vi.fn(),
  lookupStore: vi.fn(),
}));
vi.mock('@api/middleware/error-handler', () => ({
  AppError: class AppError extends Error {
    constructor(
      public statusCode: number,
      public code: string,
      message: string
    ) {
      super(message);
    }
  },
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: m.auditLog,
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
// In-memory stand-ins for the journal, the limits and the store reads (the real ones run on workerd).
vi.mock('@api/mcp/agent-change/journal', () => ({
  MCP_TOOL_PREFIX: 'mcp:',
  PENDING_TTL_MS: 86_400_000,
  UNDO_WINDOW_MS: 86_400_000,
  putApplied: (...a: unknown[]) => m.putApplied(...a),
  markUndone: vi.fn().mockResolvedValue(true),
  unmarkUndone: vi.fn().mockResolvedValue(true),
  getApplied: vi.fn(),
  listApplied: vi.fn().mockResolvedValue([]),
  putRequest: (...a: unknown[]) => m.putRequest(...a),
  getRequest: vi.fn(),
  listRequests: vi.fn().mockResolvedValue([]),
  moveRequest: vi.fn().mockResolvedValue(true),
  bumpCounter: (...a: unknown[]) => m.bump(...a),
  sha: async (v: unknown) => JSON.stringify(v ?? null),
  viewHashOf: async () => 'view-hash',
}));
vi.mock('@api/mcp/agent-change/settings', () => ({
  loadAgentApprovalSettings: async () => ({
    priceDropPercent: 20,
    couponPercent: 30,
    couponFixedMinor: 50_000,
    windowHours: 24,
    productsPerHour: 20,
  }),
}));
vi.mock('@api/mcp/agent-change/adapters', () => ({
  readLive: vi.fn().mockResolvedValue({}),
  applyInverse: vi.fn(),
  planFor: async (tool: string, ctx: { store: { id: string } }, args: { id: string }) => {
    if (args.id === 'missing') {
      const { AppError } = await import('@api/middleware/error-handler');
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }
    return {
      cls: tool === 'test_delete' ? 'pending' : 'instant_undo',
      plan: {
        label: args.id,
        fields: { name: { before: 'a', after: 'b' } },
        reasons: tool === 'test_delete' ? ['delete'] : [],
        productChange: false,
        inverse: async () => null,
      },
    };
  },
}));

import { registerMerchantWriteTool, type WriteToolSpec } from '@api/mcp/merchant-write';
import { MERCHANT_SCOPES, type MerchantAuth } from '@api/mcp/merchant-auth';
import { AppError } from '@api/middleware/error-handler';

const STORE = { id: 'store-a', name: 'A', slug: 'a', currency: 'EGP', domain: null };

type Handler = (args: Record<string, unknown>, extra: { authInfo: MerchantAuth }) => Promise<any>;

function register(spec: WriteToolSpec<any>): Handler {
  let handler!: Handler;
  registerMerchantWriteTool(
    { registerTool: (_n: string, _d: unknown, h: Handler) => (handler = h) } as any,
    STORE,
    spec
  );
  return handler;
}

function auth(over: Partial<MerchantAuth> = {}): MerchantAuth {
  return {
    token: 'fp',
    clientId: 'key-1',
    keyId: 'key-1',
    userId: 'user-1',
    role: 'store_admin',
    storeId: 'store-a',
    scopes: [MERCHANT_SCOPES.write, MERCHANT_SCOPES.destructive],
    ip: '203.0.113.5',
    userAgent: 'vitest',
    ...over,
  } as MerchantAuth;
}

const mutate = vi.fn();
const plain: WriteToolSpec<any> = {
  name: 'test_write',
  description: 'd',
  input: { id: z.string() },
  permission: 'products:write',
  audit: { action: 'thing.updated', resourceType: 'thing', resourceId: a => a.id },
  run: async a => {
    mutate(a);
    return { id: a.id };
  },
};
const destructive: WriteToolSpec<any> = {
  name: 'test_delete',
  description: 'd',
  input: { id: z.string() },
  destructive: true,
  permission: 'products:delete',
  audit: { action: 'thing.deleted', resourceType: 'thing', resourceId: a => a.id },
  run: async a => {
    mutate(a);
    return { id: a.id, deleted: true };
  },
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  mutate.mockReset();
  m.featureEnabled.mockResolvedValue(true);
  m.settings.mockResolvedValue({ settings: {} });
  m.insertAuditLog.mockResolvedValue(undefined);
  m.auditLog.mockResolvedValue(undefined);
  m.putApplied.mockResolvedValue(undefined);
  m.putRequest.mockResolvedValue(undefined);
  m.bump.mockResolvedValue(1);
});

describe('permitted write', () => {
  it('runs the mutation and writes intent + completed audit rows with actor=mcp', async () => {
    const h = register(plain);
    const res = await h({ id: 't1' }, { authInfo: auth() });
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      id: 't1',
      change: { undoable: false },
    });
    expect(mutate).toHaveBeenCalledTimes(1);

    const intent = m.insertAuditLog.mock.calls[0][0];
    expect(intent).toMatchObject({
      action: 'thing.updated',
      userId: 'user-1',
      storeId: 'store-a',
      resourceId: 't1',
    });
    expect(intent.details).toMatchObject({ actor: 'mcp', keyId: 'key-1', phase: 'intent' });
    expect(m.auditLog.mock.calls[0][0].details).toMatchObject({ actor: 'mcp', phase: 'completed' });
  });

  it('journals the change BEFORE it runs', async () => {
    const order: string[] = [];
    m.putApplied.mockImplementation(async () => void order.push('journal'));
    const h = register({
      ...plain,
      run: async a => {
        order.push('run');
        return { id: a.id };
      },
    });
    await h({ id: 't1' }, { authInfo: auth() });
    expect(order.slice(0, 2)).toEqual(['journal', 'run']);
  });
});

describe('store scope', () => {
  it('refuses (403) a key that belongs to another store', async () => {
    const h = register(plain);
    await expect(h({ id: 't1' }, { authInfo: auth({ storeId: 'store-b' }) })).rejects.toThrow(
      /FORBIDDEN.*does not belong/
    );
    expect(mutate).not.toHaveBeenCalled();
    expect(m.insertAuditLog).not.toHaveBeenCalled();
  });

  it('turns a service 404 (foreign or missing id) into the same FORBIDDEN, no oracle', async () => {
    const h = register(plain);
    await expect(h({ id: 'missing' }, { authInfo: auth() })).rejects.toThrow(
      /FORBIDDEN.*not found in this store/
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it('a failed run is audited, and its journal row is made inert', async () => {
    const h = register({
      ...plain,
      run: async () => {
        throw new AppError(404, 'NOT_FOUND', 'gone');
      },
    });
    await expect(h({ id: 't1' }, { authInfo: auth() })).rejects.toThrow(/FORBIDDEN.*not found/);
    expect(m.auditLog.mock.calls[0][0].details).toMatchObject({ phase: 'failed', actor: 'mcp' });
    expect(m.putApplied.mock.calls.at(-1)![1].agent.state).toBe('failed');
  });
});

describe('scope, RBAC, entitlement, switch', () => {
  it('refuses a key without the write scope', async () => {
    const h = register(plain);
    await expect(
      h({ id: 't' }, { authInfo: auth({ scopes: [MERCHANT_SCOPES.read] }) })
    ).rejects.toThrow(/FORBIDDEN/);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('refuses when the key owner lacks the admin route permission (staff cannot delete products)', async () => {
    const h = register(destructive);
    await expect(h({ id: 't' }, { authInfo: auth({ role: 'staff' }) })).rejects.toThrow(
      /products:delete/
    );
  });

  it('refuses a key owned by a platform super_admin (ORDER-MONEY-SUPERADMIN)', async () => {
    const h = register(plain);
    await expect(h({ id: 't' }, { authInfo: auth({ role: 'super_admin' }) })).rejects.toThrow(
      /super-admin/
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it('refuses on a plan without MCP writes (merchant_mcp_write off)', async () => {
    m.featureEnabled.mockImplementation(
      async (_s: string, k: string) => k !== 'merchant_mcp_write'
    );
    const h = register(plain);
    await expect(h({ id: 't' }, { authInfo: auth() })).rejects.toThrow(/Growth or Business/);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('refuses when the merchant switched MCP writes off for the store', async () => {
    m.settings.mockResolvedValue({ settings: { mcpWriteEnabled: false } });
    const h = register(plain);
    await expect(h({ id: 't' }, { authInfo: auth() })).rejects.toThrow(
      /turned MCP write tools off/
    );
    expect(mutate).not.toHaveBeenCalled();
    expect(m.insertAuditLog).not.toHaveBeenCalled();
  });

  it("refuses when the route's own feature (e.g. coupons) is off for the store", async () => {
    m.featureEnabled.mockImplementation(async (_s: string, k: string) => k !== 'coupons');
    const h = register({ ...plain, feature: 'coupons' });
    await expect(h({ id: 't' }, { authInfo: auth() })).rejects.toThrow(/"coupons" feature/);
  });
});

describe('a destructive call never runs; it waits for the merchant', () => {
  it('returns pending_approval, changes nothing, and tells the assistant no numbers', async () => {
    const h = register(destructive);
    const res = JSON.parse((await h({ id: 't1' }, { authInfo: auth() })).content[0].text);
    expect(res).toMatchObject({ status: 'pending_approval', reasons: ['a delete'] });
    expect(typeof res.requestId).toBe('string');
    expect(mutate).not.toHaveBeenCalled();
    expect(m.putRequest).toHaveBeenCalledTimes(1);
    expect(m.putApplied).not.toHaveBeenCalled();
  });

  it('a confirm token, a previously issued token or any extra argument is not an approval', async () => {
    const h = register(destructive);
    for (const extra of [{ confirmToken: 'abc' }, { confirmToken: '' }, { approved: true }]) {
      const res = JSON.parse(
        (await h({ id: 't1', ...extra }, { authInfo: auth() })).content[0].text
      );
      expect(res.status).toBe('pending_approval');
    }
    expect(mutate).not.toHaveBeenCalled();
  });

  it('the request is audited as pending, and an audit failure refuses it', async () => {
    const h = register(destructive);
    await h({ id: 't1' }, { authInfo: auth() });
    expect(m.insertAuditLog.mock.calls[0][0].details).toMatchObject({
      outcome: 'pending_approval',
    });
    m.insertAuditLog.mockRejectedValue(new Error('db down'));
    await expect(h({ id: 't2' }, { authInfo: auth() })).rejects.toThrow(/audit log/);
  });
});

describe('audit and journal fail closed', () => {
  it('does NOT run the mutation when the intent audit row cannot be written', async () => {
    m.insertAuditLog.mockRejectedValue(new Error('db down'));
    const h = register(plain);
    await expect(h({ id: 't1' }, { authInfo: auth() })).rejects.toThrow(
      /audit log could not be written/
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it('does NOT run the mutation when the journal row cannot be written', async () => {
    m.putApplied.mockRejectedValue(new Error('journal down'));
    const h = register(plain);
    await expect(h({ id: 't1' }, { authInfo: auth() })).rejects.toThrow(/change journal/);
    expect(mutate).not.toHaveBeenCalled();
  });
});
