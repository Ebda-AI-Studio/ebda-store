/**
 * The assistant's read tools reuse the Merchant MCP read handlers VERBATIM (Ruling SL-STORE-2: one definition of what a "product" or an "order
 * summary" is, one place that masks e-mails and addresses). Nothing is copied: the handlers are the ones `buildMerchantMcpServer` registers, called
 * in-process through the SDK's in-memory transport with a read-only auth (`merchant:read` only, so even a write tool name could not run).
 * Only the allow-listed names below can be called, each behind the RBAC permission the admin route demands of that role.
 */
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { AWAITING_PAYMENT_CONFIRMATION, regionMonthStart, regionYearMonth } from '@ebda/shared';
import logger from '../lib/logger';
import { storeDb } from '../lib/repo-factory';
import { latestPaymentIsOnline } from '../lib/revenue-sql';
import { hasPermission, type Permission, type Role } from '../middleware/rbac';
import { MERCHANT_SCOPES } from '../mcp/merchant-auth';
import type { McpStore } from '../mcp/resolve-store';
import { formatMoneyFields } from './money';
import { loadMcpSdk } from '../lib/lazy-modules';

/** Tool -> the permission the admin screen's route demands. A name that is not here cannot be called. */
// pq-allow(unused-export): imported by tests/unit/assistant-adapter.test.ts
export const READ_PERMISSIONS = {
  admin_list_products: 'products:read',
  admin_get_product: 'products:read',
  admin_list_orders: 'orders:read',
  admin_get_order: 'orders:read',
  admin_list_customers: 'orders:read',
  admin_get_customer: 'orders:read',
  admin_get_analytics: 'analytics:read',
  admin_get_funnel: 'store:settings',
} as const satisfies Record<string, Permission>;
export type ReadToolName = keyof typeof READ_PERMISSIONS;

const MERCHANT_ROLES: ReadonlySet<string> = new Set(['store_admin', 'staff', 'super_admin']);

export class ReadForbidden extends Error {
  constructor(readonly tool: string) {
    super(`forbidden: ${tool}`);
    this.name = 'ReadForbidden';
  }
}

/** The store of THIS turn, resolved from its own DO (an id that is not this store's is simply absent: 404, never another store's row). */
async function mcpStore(storeId: string): Promise<McpStore> {
  const row = await (
    await storeDb(storeId)
  ).store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, slug: true, currency: true, domain: true },
  });
  if (!row) throw new Error('store not found');
  return row as McpStore;
}

/**
 * How many products the store has in each status: the same rows the admin list counts (not deleted). The list is one page of 10 and the assistant
 * counted its rows: "9 active" of 11 (live 2026-12-07).
 */
// pq-allow(unused-export): asserted by tests/unit/assistant-answers-round-3.test.ts
export async function productCounts(storeId: string): Promise<Record<string, number>> {
  const db = await storeDb(storeId);
  const count = (status: 'active' | 'draft' | 'archived') =>
    db.product.count({ where: { storeId, deletedAt: null, status } });
  const [active, draft, archived] = await Promise.all([
    count('active'),
    count('draft'),
    count('archived'),
  ]);
  return { active, draft, archived };
}

/**
 * The orders a sales figure leaves out because their online payment has not arrived (`latestPaymentIsOnline`, the revenue definition's own
 * test), placed in the figure's window; no window = this month so far, as the analytics read defaults.
 */
export async function waitingForPayment(
  storeId: string,
  from?: string,
  to?: string
): Promise<number> {
  const db = await storeDb(storeId);
  const now = new Date();
  const where = {
    storeId,
    deletedAt: null,
    paymentStatus: 'unpaid' as const,
    // NOT the whole non-revenue list: an InstaPay order waiting for confirmation is the case to name
    status: { notIn: ['cancelled' as const, 'refunded' as const] },
    createdAt: {
      gte: from ? new Date(from) : regionMonthStart(regionYearMonth(now)),
      lte: to ? new Date(to) : now,
    },
  };
  // by keyset pages, so the number said is the number (cash on delivery is unpaid too and fills pages)
  let waiting = 0;
  let cursor: string | undefined;
  for (let scanned = 0; scanned < 20_000; ) {
    const page = (await db.order.findMany({
      where,
      select: {
        id: true,
        status: true,
        payments: { select: { id: true, provider: true, createdAt: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })) as Array<{
      id: string;
      status?: string;
      payments?: Parameters<typeof latestPaymentIsOnline>[0];
    }>;
    waiting += page.filter(
      o => o.status === AWAITING_PAYMENT_CONFIRMATION || latestPaymentIsOnline(o.payments ?? [])
    ).length;
    if (page.length < 500) break;
    scanned += page.length;
    cursor = page[page.length - 1]!.id;
  }
  return waiting;
}

export async function callMerchantRead(
  ctx: { storeId: string; userId: string; role: string },
  tool: ReadToolName,
  args: Record<string, unknown>,
  deps: { store?: McpStore } = {}
): Promise<unknown> {
  const need = READ_PERMISSIONS[tool];
  // A merchant role only: a shopper holds `orders:read` for their OWN orders, which is not this surface.
  if (!need || !MERCHANT_ROLES.has(ctx.role) || !hasPermission(ctx.role as Role, need))
    throw new ReadForbidden(tool);
  const store = deps.store ?? (await mcpStore(ctx.storeId));
  if (store.id !== ctx.storeId) throw new ReadForbidden(tool); // never a store other than the turn's own
  const auth: AuthInfo & { keyId: string; userId: string; role: string; storeId: string } = {
    token: 'in-process',
    clientId: 'assistant',
    scopes: [MERCHANT_SCOPES.read],
    keyId: 'assistant',
    userId: ctx.userId,
    role: ctx.role,
    storeId: ctx.storeId,
  };
  // loaded on the first assistant read, not at Worker startup (the MCP server module and its tool schemas cost startup CPU, Cloudflare startup limit)
  const { buildMerchantMcpServer } = await import('../mcp/merchant-mcp-server.js');
  const server = buildMerchantMcpServer(await loadMcpSdk(), store, { amountsAsText: true });
  // A one-request transport: the SDK's Client (ajv + schema validators, ~200 KB of bundle) is not needed to ask a server for one tool call.
  let reply!: (m: JSONRPCMessage) => void;
  const answered = new Promise<JSONRPCMessage>(r => (reply = r));
  const transport: Transport = {
    start: async () => undefined,
    close: async () => undefined,
    send: async m => reply(m),
  };
  await server.connect(transport);
  try {
    transport.onmessage?.(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } },
      { authInfo: auth }
    );
    const m = (await answered) as {
      result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
      error?: unknown;
    };
    if (m.error || !m.result || m.result.isError) throw new Error('tool refused');
    const text = m.result.content?.find(c => c.type === 'text')?.text ?? '';
    // Amounts are stored in piastres: the model gets them written out in the store's currency and never converts (see money.ts).
    const out = formatMoneyFields(JSON.parse(text) as unknown, store.currency);
    // only the unfiltered list: a search has its own total, and the store's counts beside it would be read as the search's
    if (tool === 'admin_list_products' && !args.search && !args.status && !args.stock)
      return { ...(out as object), countsByStatus: await productCounts(store.id) };
    if (tool === 'admin_get_analytics') {
      const waiting = await waitingForPayment(
        store.id,
        args.from as string | undefined,
        args.to as string | undefined
      ).catch(err => {
        // the figures still answer; only the extra line is missing
        logger.warn({ err, storeId: store.id }, '[assistant] waiting-for-payment count failed');
        return 0;
      });
      if (waiting > 0) return { ...(out as object), waitingForPayment: waiting };
    }
    return out;
  } finally {
    await server.close().catch(() => undefined);
  }
}
