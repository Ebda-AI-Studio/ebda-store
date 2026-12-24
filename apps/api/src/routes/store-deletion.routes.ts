import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import { authenticate, authorize, rejectImpersonated } from '../middleware/auth';
import { adminReadLimiter } from '../middleware/security';
import { requireMfaEnrolled, requireRecentLogin } from '../middleware/require-mfa';
import { requireStoreAccess } from '../middleware/store-access';
import { tenantContext } from '../middleware/tenant-context';
import { AppError } from '../middleware/error-handler';
import { createStoreExportLimiter } from '../middleware/store-export-limiter';
import {
  previewStoreDeletion,
  scheduleStoreDeletion,
  cancelStoreDeletion,
  readDeletionStatus,
  releaseHeldDeletion,
} from '../services/store-deletion.service';
import { productionDeletionDeps } from '../services/store-deletion.wiring';
import { exportPreview, exportStoreBundle } from '../services/store-export.wiring';

/**
 * Owner self-service store lifecycle (SELF-SERVICE gap A11, Ruling STORE-LIFECYCLE-1): delete the store behind a confirm token +
 * typed slug + 14-day cooling-off that can be cancelled, and export every table. OWNER ONLY (checked in the service against
 * `store.ownerId`; a staff member or a non-owner store admin is 403). The store id is ALWAYS the path param.
 *
 * Super-admin override: `DELETE /stores/:id` (store.routes.ts) stays super_admin-only and immediate, for support and test stores.
 * Money in flight / billing guards are enforced at preview, at schedule AND again at execution.
 *
 * `requireMfaEnrolled` only binds super_admin (it is a no-op for merchants today). The owner's step-up is THREE things: a RECENT
 * interactive sign-in (`requireRecentLogin`, TEN-4: 403 STEP_UP_REQUIRED on the preview and on the schedule, the two owner actions
 * that can lead to a deletion), the typed slug and the single-use token. Cancel and read stay open to a stale session on purpose
 * (cancelling only ever keeps data). The 14-day job runs with no session; the sign-in is proven when the deletion is SCHEDULED and
 * the job re-checks the requester is still the owner. Impersonated sessions are refused.
 */
const router = Router();
// Every route declares ':storeId' itself; the bare '/' mount cannot set the RLS tenant context (F2), so the param hook does.
router.param('storeId', tenantContext);
const ownerRoles = authorize('store_admin', 'super_admin');
const guard = [
  authenticate,
  requireMfaEnrolled,
  ownerRoles,
  requireStoreAccess,
  rejectImpersonated,
] as const;

// Non-strict on purpose: a `storeId` (or anything else) in the body is stripped and never read; the store id is the path param.
const scheduleBody = z.object({
  confirmToken: z.string().min(10).max(2000),
  typedSlug: z.string().min(1).max(100),
});

function actor(req: Request) {
  return { storeId: req.params.storeId, userId: req.user!.userId };
}
// Read + cancel also accept super_admin (platform override, audited in the service); preview, schedule and export stay owner-only.
function actorWithRole(req: Request) {
  return { ...actor(req), role: req.user!.role };
}

router.get(
  '/stores/:storeId/deletion',
  ...guard,
  adminReadLimiter, // GETs skip the global limiter (rate-limit coverage invariant); keyed on req.user, so after authenticate
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({
        success: true,
        data: await readDeletionStatus(actorWithRole(req), productionDeletionDeps()),
      });
    } catch (e) {
      next(e);
    }
  }
);

router.post(
  '/stores/:storeId/deletion/preview',
  ...guard,
  requireRecentLogin, // TEN-4: a stolen session must not even learn the deletion token
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = await previewStoreDeletion(actor(req), productionDeletionDeps());
      if (!p.ok) {
        throw new AppError(409, p.reasons[0].code, p.reasons[0].message, {
          reasons: p.reasons,
        } as never);
      }
      res.json({ success: true, data: p });
    } catch (e) {
      next(e);
    }
  }
);

router.post(
  '/stores/:storeId/deletion',
  ...guard,
  requireRecentLogin, // TEN-4: scheduling an irreversible deletion needs a recent sign-in (password + second factor)
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = scheduleBody.parse(req.body ?? {});
      const r = await scheduleStoreDeletion(
        { ...actor(req), ...body, ownerEmail: req.user!.email || undefined },
        productionDeletionDeps()
      );
      res
        .status(202)
        .json({ success: true, data: { id: r.id, state: r.state, executeAfter: r.executeAfter } });
    } catch (e) {
      next(e);
    }
  }
);

router.delete(
  '/stores/:storeId/deletion',
  ...guard,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const r = await cancelStoreDeletion(
        // a super_admin cancel must not email the super admin as if they were the owner
        {
          ...actorWithRole(req),
          ownerEmail: req.user!.role === 'super_admin' ? undefined : req.user!.email || undefined,
        },
        productionDeletionDeps()
      );
      res.json({ success: true, data: { id: r.id, state: r.state } });
    } catch (e) {
      next(e);
    }
  }
);

// Ruling ACCOUNT-CLOSE-2: a super admin lets the deletion of a store we suspended go ahead. Irreversible once it runs, so it needs
// a recent sign-in like the other two owner actions; a LEGAL hold (LEGAL-STOP-1223) is refused inside the service.
router.post(
  '/stores/:storeId/deletion/release',
  ...guard,
  authorize('super_admin'),
  requireRecentLogin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const r = await releaseHeldDeletion(actorWithRole(req), productionDeletionDeps());
      res.json({
        success: true,
        data: { id: r.id, state: r.state, executeAfter: r.executeAfter },
      });
    } catch (e) {
      next(e);
    }
  }
);

const exportLimiter = createStoreExportLimiter();
// Step-up (M2): the export carries customer PII, so it needs the same single-use token as the delete. Step 1 issues it (owner only).
router.post(
  '/stores/:storeId/export/preview',
  ...guard,
  requireRecentLogin, // TEN-4: the bundle carries every customer's personal data: a stolen session must not even get the token
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ success: true, data: await exportPreview(actor(req)) });
    } catch (e) {
      next(e);
    }
  }
);
const exportBody = z.object({ confirmToken: z.string().min(10).max(2000) });
router.post(
  '/stores/:storeId/export',
  ...guard,
  requireRecentLogin, // TEN-4: the download itself, not only the preview that issues its token
  exportLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = exportBody.parse(req.body ?? {});
      const r = await exportStoreBundle({ ...actor(req), ...body });
      if (!r.ok) {
        res.status(413).json({
          success: false,
          error: {
            code: 'EXPORT_TOO_LARGE',
            message: `Your store has more than ${r.cap} rows, which is above what a single export can carry. Export the orders, products and customers from their own pages, or contact Ebda Store support for a full export.`,
          },
        });
        return;
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(r.zip));
    } catch (e) {
      next(e);
    }
  }
);

export default router;
