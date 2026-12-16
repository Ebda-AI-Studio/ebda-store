import type { ZodRawShape } from 'zod/v3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { withStore } from '@ebda/database';
import { runInStoreTenantContext } from '../lib/store-scoped-read';
import type { FeatureKey } from '@ebda/shared';
import { featureService } from '../services/feature.service';
import type { Permission, Role } from '../middleware/rbac';
import { AppError } from '../middleware/error-handler';
import logger from '../lib/logger';
import {
  MERCHANT_SCOPES,
  assertScope,
  type MerchantAuth,
  type MerchantScope,
} from './merchant-auth';
import type { McpStore } from './resolve-store';
import { assertMerchantMay } from './run-as-merchant';
import { ok } from './tools/tool-result';

/**
 * Shared infrastructure every merchant-MCP WRITE tool goes through (Ahmad,
 * 2026-10-10, binding decision 4). ONE place for the cross-cutting concerns so
 * a new write tool cannot forget one of them — a tool is declared with
 * `registerMerchantWriteTool` and never touches scope/confirm/audit itself:
 *
 *  1. Store scope. Each tool runs inside ONE store's closure
 *     (`buildMerchantMcpServer(store)`). Defence in depth: the verified key's
 *     `auth.storeId` must equal that store (else `FORBIDDEN`, the 403 case),
 *     every service call runs inside `runInTenantContext(store.id)`, and a
 *     store-scoped service's 404 (an id that belongs to another store, or to
 *     none) is surfaced as the SAME `FORBIDDEN: ... not found in this store`
 *     for both — no cross-store existence oracle.
 *  2. Plan + switch. The `merchant_mcp_write` feature (plan: Growth + Business,
 *     Feature-Matrix override wins) AND the merchant's own
 *     `store.settings.mcpWriteEnabled` (absent = on) must both allow the write.
 *  3. RBAC. The key acts AS its owning user: the same `Permission`/role the
 *     admin route demands of that user is demanded here (staff cannot delete
 *     products over MCP any more than in the dashboard), plus the same
 *     `requireFeature` key the route carries (coupons, inventory, returns).
 *  4. What the call does is decided on the server (agent-change/engine.ts,
 *     Ruling AGENT-MERCHANT-RULE-1): an everyday reversible change runs at
 *     once, is journaled and can be undone for 24 hours; a large price drop,
 *     large or open-ended coupon, delete, cancel, refund or return decision
 *     waits for the merchant's approval, signed in, inside your dashboard. No token or
 *     argument from the caller can turn a waiting request into a change.
 *  5. Audit, fail closed. An `intent` row (actor=mcp) is written BEFORE the
 *     mutation through the append-only definer, and its failure REFUSES the
 *     write. A `completed`/`failed` row follows (best-effort: the mutation
 *     already happened, so a failure there is logged, not thrown).
 *  6. Rate limit: `ADMIN_WRITE_TOOL_NAMES` (admin-write.tools.ts) feeds the
 *     write limiter in routes/mcp-admin.routes.ts.
 */

/** Appended to every write tool's description: the assistant is told the rule the server enforces. */
const WRITE_NOTE =
  'A large or irreversible change waits for the merchant’s approval in your dashboard and returns status pending_approval with a requestId; ' +
  'nothing is changed until then. Everyday changes run at once and the merchant can undo them for 24 hours.';

/** The FeatureKey gating writes, layered UNDER `merchant_mcp`. */
export const MERCHANT_MCP_WRITE_FEATURE = 'merchant_mcp_write' as const;

/**
 * Plan/feature half + merchant-switch half of the write gate. Throws the same
 * `FORBIDDEN:`-prefixed plain Error `assertScope` uses (the SDK turns a thrown
 * Error into `{ isError: true }`).
 */
export async function assertMerchantWriteEnabled(storeId: string, tool: string): Promise<void> {
  const enabled = await featureService.isFeatureEnabled(storeId, MERCHANT_MCP_WRITE_FEATURE);
  if (!enabled) {
    throw new Error(
      `FORBIDDEN: ${tool} is not available on this store's plan (MCP write tools need Growth or ` +
        'Business) or was switched off by the platform.'
    );
  }
  // NEVER-stale read (a permission switch): straight from the DB, no cache layer.
  const row = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { settings: true } })
  );
  const settings = (row?.settings ?? {}) as Record<string, unknown>;
  if (settings.mcpWriteEnabled === false) {
    throw new Error(
      `FORBIDDEN: ${tool} is disabled for this store. The store owner turned MCP write tools off ` +
        '(Settings > Integrations > Merchant MCP).'
    );
  }
}

/** 404 from a store-scoped service => FORBIDDEN (no existence oracle). Other errors pass through. */
export function mapStoreScopeError(err: unknown, tool: string): never {
  if (err instanceof AppError && err.statusCode === 404) {
    throw new Error(
      `FORBIDDEN: ${tool}: the target was not found in this store (it does not exist, or belongs to another store).`
    );
  }
  throw err;
}

export interface WriteToolContext {
  store: McpStore;
  auth: MerchantAuth;
  /** Run `fn` inside this store's tenant context (RLS GUCs set). */
  inStore: <T>(fn: () => Promise<T>) => Promise<T>;
}

export interface WriteToolSpec<S extends ZodRawShape> {
  name: string;
  description: string;
  /** Tool input (a zod RAW SHAPE). */
  input: S;
  /** Delete / cancel / pay-back: needs the destructive scope, and the change always waits for the merchant's approval in your dashboard. */
  destructive?: boolean;
  /** RBAC permission the owning user must hold — the SAME one the admin route uses. */
  permission?: Permission;
  /** Alternative to `permission` for routes guarded by `authorize(...roles)`. */
  roles?: readonly Role[];
  /** Extra extension check for a role-dependent argument (e.g. gateway refund). */
  extraAuthorize?: (args: any, auth: MerchantAuth) => void;
  /** The `requireFeature(...)` key the equivalent admin route carries. */
  feature?: FeatureKey;
  audit: {
    action: string;
    resourceType: string;
    resourceId?: (args: any, result?: any) => string | undefined;
    details?: (args: any, result?: any) => Record<string, unknown>;
  };
  /** The mutation. MUST call the same service method the admin route calls. */
  run: (args: any, ctx: WriteToolContext) => Promise<Record<string, unknown>>;
}

/**
 * Registers one merchant-MCP write tool with the full gate chain above.
 */
export function registerMerchantWriteTool<S extends ZodRawShape>(
  server: McpServer,
  store: McpStore,
  spec: WriteToolSpec<S>
): void {
  const inputSchema: ZodRawShape = spec.input;
  const scope: MerchantScope = spec.destructive
    ? MERCHANT_SCOPES.destructive
    : MERCHANT_SCOPES.write;

  server.registerTool(
    spec.name,
    { description: `${spec.description} ${WRITE_NOTE}`, inputSchema },
    // pq-allow(no-any): the SDK hands the handler the zod-parsed arguments of this tool and the auth info; both are checked right below
    async (args: any, extra: any) => {
      // 1. Scope, then store match (the 403 case), then plan + switch.
      const auth = assertScope(extra?.authInfo, scope, spec.name);
      if (auth.storeId !== store.id) {
        logger.warn(
          { tool: spec.name, keyStoreId: auth.storeId, storeId: store.id },
          '[mcp write] key/store mismatch refused'
        );
        throw new Error(`FORBIDDEN: ${spec.name}: this key does not belong to this store.`);
      }
      await assertMerchantWriteEnabled(store.id, spec.name);

      // 2. RBAC of the owning user + the route's feature gate (shared with the assistant: run-as-merchant.ts). A platform
      //    super_admin never runs a store's own workflow (ORDER-MONEY-SUPERADMIN), so its keys are refused there.
      await assertMerchantMay({
        storeId: store.id,
        userId: auth.userId,
        role: auth.role,
        tool: spec.name,
        permission: spec.permission,
        roles: spec.roles,
        feature: spec.feature,
      });
      spec.extraAuthorize?.(args, auth);

      const ctx: WriteToolContext = {
        store,
        auth,
        inStore: fn => runInStoreTenantContext(store.id, fn),
      };

      // 3. What the call does is decided on the server (agent-change/engine.ts): an everyday reversible change runs at once and is
      //    journaled with a 24-hour undo; a large, deleting, cancelling or refunding one waits for the merchant's approval inside
      //    the dashboard. Nothing the caller sends (no token, no argument) can turn a waiting request into a change.
      // loaded on the first write, not at Worker startup: the engine pulls the store adapters and the journal (startup budget, store#1434)
      const { submitAgentWrite } = await import('./agent-change/engine.js');
      return ok(await submitAgentWrite(spec as WriteToolSpec<ZodRawShape>, args, ctx));
    }
  );
}
