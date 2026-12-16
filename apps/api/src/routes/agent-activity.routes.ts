/**
 * Agent activity: what a merchant's own assistant (a Merchant MCP key) did, and what it is waiting to do.
 * Ruling AGENT-MERCHANT-RULE-1; the server-side rules are in mcp/agent-change/engine.ts.
 *
 *   GET  /stores/:id/integrations/agent-activity                              - settings, waiting requests (live values), recent changes
 *   PUT  /stores/:id/integrations/agent-activity/settings                     - the merchant's limits (clamped to safe bounds)
 *   POST /stores/:id/integrations/agent-activity/requests/:requestId/approve  - apply once, after re-reading the store
 *   POST /stores/:id/integrations/agent-activity/requests/:requestId/reject
 *   POST /stores/:id/integrations/agent-activity/changes/:changeId/undo       - within 24 hours, refused if a field changed since
 *
 * These routes take the merchant's signed-in session only (`authenticate`); a Merchant MCP key is not a credential here, so an assistant can
 * never approve its own request. Approve and the limits need a recent sign-in (TEN-4), like the other credential-class changes.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import { authenticate, authorize, rejectImpersonated } from '../middleware/auth';
import { requireMfaEnrolled, requireRecentLogin } from '../middleware/require-mfa';
import { requireStoreAccess } from '../middleware/store-access';
import { requireFeature } from '../middleware/feature-gate';
import { adminReadLimiter, writeLimiter } from '../middleware/security';
import { AppError } from '../middleware/error-handler';
import { StoreService } from '../services/store.service';
import { getAuthUser } from '../utils/store-helpers';
import type { McpStore } from '../mcp/resolve-store';
import type { Actor } from '../mcp/agent-change/engine';
import {
  AGENT_APPROVAL_BOUNDS,
  AGENT_APPROVAL_DEFAULTS,
  loadAgentApprovalSettings,
  resolveAgentApprovalSettings,
} from '../mcp/agent-change/settings';

const router = Router({ mergeParams: true });

// The change engine, its store adapters and the MCP write-tool declarations are loaded on the first request to these routes, not at Worker
// startup (a Worker pays for every module it evaluates before its first request: store#1434 startup budget).
const engine = () => import('../mcp/agent-change/engine.js');
const writeToolSpec = async () =>
  (await import('../mcp/tools/admin-write.tools.js')).getWriteToolSpec;

const chain = [
  authenticate,
  requireMfaEnrolled,
  authorize('store_admin', 'super_admin'),
  requireStoreAccess,
  requireFeature('merchant_mcp'),
] as const;

const BASE = '/:id/integrations/agent-activity';

async function storeOf(storeId: string): Promise<McpStore> {
  const s = await StoreService.getById(storeId);
  return { id: s.id, name: s.name, slug: s.slug, currency: s.currency, domain: s.domain ?? null };
}
const actorOf = (req: Request): Actor => {
  const u = getAuthUser(req);
  return { userId: u.userId, role: u.role, ip: req.ip, userAgent: req.get('user-agent') };
};
const idParam = z.string().uuid();

router.get(
  BASE,
  ...chain,
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = req.params.id;
      const store = await storeOf(storeId);
      const view = await (await engine()).agentActivityView(storeId, store, await writeToolSpec());
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        success: true,
        data: {
          ...view,
          currency: store.currency,
          settings: await loadAgentApprovalSettings(storeId),
          defaults: AGENT_APPROVAL_DEFAULTS,
          bounds: AGENT_APPROVAL_BOUNDS,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

const settingsSchema = z
  .object({
    priceDropPercent: z.number().int(),
    couponPercent: z.number().int(),
    couponFixedMinor: z.number().int(),
    windowHours: z.number().int(),
    productsPerHour: z.number().int(),
  })
  .strict();

router.put(
  `${BASE}/settings`,
  ...chain,
  rejectImpersonated,
  requireRecentLogin,
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = settingsSchema.parse(req.body);
      // Clamped into the safe bounds: no stored value can switch the approval step off.
      const value = resolveAgentApprovalSettings(body);
      await StoreService.setAgentApprovalSettings(
        req.params.id,
        value as unknown as Record<string, number>
      );
      res.json({ success: true, data: { settings: value } });
    } catch (err) {
      next(err);
    }
  }
);

const approveSchema = z.object({ viewHash: z.string().min(8).max(128) }).strict();

router.post(
  `${BASE}/requests/:requestId/approve`,
  ...chain,
  rejectImpersonated,
  requireRecentLogin,
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = req.params.id;
      const requestId = idParam.parse(req.params.requestId);
      const { viewHash } = approveSchema.parse(req.body ?? {});
      const out = await (
        await engine()
      ).approveRequest(
        await storeOf(storeId),
        requestId,
        viewHash,
        actorOf(req),
        await writeToolSpec()
      );
      res.setHeader('Cache-Control', 'private, no-store');
      if (out.status === 'applied')
        return void res.json({
          success: true,
          data: { status: 'applied', changeId: out.changeId },
        });
      if (out.status === 'changed')
        // The store is not as the merchant saw it: nothing was written; here are the values as they are now.
        return void res.status(409).json({
          success: false,
          error: {
            code: 'CHANGED_SINCE_REQUEST',
            message:
              'The values changed since you opened this request. Review them and approve again.',
            details: { view: out.view },
          },
        });
      throw new AppError(
        409,
        'REQUEST_NOT_AVAILABLE',
        `This request is no longer waiting (${out.reason}).`
      );
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  `${BASE}/requests/:requestId/reject`,
  ...chain,
  rejectImpersonated,
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await (
        await engine()
      ).rejectRequest(req.params.id, idParam.parse(req.params.requestId), actorOf(req));
      if (out !== 'rejected')
        throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'This request is no longer waiting.');
      res.json({ success: true, data: { status: 'rejected' } });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  `${BASE}/changes/:changeId/undo`,
  ...chain,
  rejectImpersonated,
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = req.params.id;
      const out = await (
        await engine()
      ).undoChange(
        await storeOf(storeId),
        idParam.parse(req.params.changeId),
        actorOf(req),
        await writeToolSpec()
      );
      res.setHeader('Cache-Control', 'private, no-store');
      if (out.status === 'undone')
        return void res.json({ success: true, data: { status: 'undone' } });
      if (out.status === 'changed_since')
        return void res.status(409).json({
          success: false,
          error: {
            code: 'CHANGED_SINCE_CHANGE',
            message:
              'Undo was refused: these fields were changed after the assistant changed them, so putting the old values back would overwrite your newer edit.',
            details: { fields: out.fields },
          },
        });
      throw new AppError(409, 'UNDO_NOT_AVAILABLE', `Undo is not available (${out.reason}).`);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
