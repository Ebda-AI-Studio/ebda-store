/**
 * Shopify cloner: preview a public Shopify storefront, import it as DRAFT products, follow the job, read the result report.
 *
 * Mounted at the bare `/stores` prefix; every route declares its own `/:storeId/...` path.
 * Chain on every route: authenticate -> authorize('store_admin','super_admin') -> requireStoreAccess -> requireFeature('bulk_operations').
 * `storeId` comes ONLY from the route param; nothing in a body names a store or an entity. Writes sit behind `writeLimiter` and
 * the per-store hourly limiter.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod/v3';
import { authenticate, authorize } from '../middleware/auth';
import { requireStoreAccess } from '../middleware/store-access';
import { requireFeature } from '../middleware/feature-gate';
import { tenantContext } from '../middleware/tenant-context';
import { adminReadLimiter, writeLimiter, shopifyImportStoreLimiter } from '../middleware/security';
import * as svc from '../services/shopify-import.service';
import { publishImport, undoImport } from '../services/shopify-import-extras.service';

const router = Router();
router.param('storeId', tenantContext);

const admin = [
  authenticate,
  authorize('store_admin', 'super_admin'),
  requireStoreAccess,
  requireFeature('bulk_operations'),
] as const;

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

const urlBody = z.object({ url: z.string().min(3).max(2048) });
const startBody = urlBody.extend({
  // The merchant's own confirmation that the store is theirs or they have its owner's permission. Stored with who and when.
  ownershipConfirmed: z.literal(true),
  include: z
    .object({ collections: z.boolean().optional(), pages: z.boolean().optional() })
    .strict()
    .optional(),
});
const publishBody = z
  .object({ acknowledgeCurrency: z.boolean().optional(), acknowledgeStock: z.boolean().optional() })
  .strict();

router.post(
  '/:storeId/shopify-import/preview',
  ...admin,
  writeLimiter,
  shopifyImportStoreLimiter,
  wrap(async (req, res) => {
    const { url } = urlBody.parse(req.body);
    res.json({ success: true, data: await svc.previewImport(req.params.storeId, url) });
  })
);

router.post(
  '/:storeId/shopify-import',
  ...admin,
  writeLimiter,
  shopifyImportStoreLimiter,
  wrap(async (req, res) => {
    const body = startBody.parse(req.body);
    const { jobId } = await svc.startImport(req.params.storeId, req.user?.userId, {
      url: body.url,
      ownershipConfirmed: true,
      include: body.include,
    });
    res.status(202).json({ success: true, data: { jobId } });
  })
);

router.get(
  '/:storeId/shopify-import',
  ...admin,
  adminReadLimiter,
  wrap(async (req, res) => {
    res.json({ success: true, data: await svc.listJobs(req.params.storeId) });
  })
);

router.get(
  '/:storeId/shopify-import/:jobId',
  ...admin,
  adminReadLimiter,
  wrap(async (req, res) => {
    res.json({ success: true, data: await svc.getJob(req.params.storeId, req.params.jobId) });
  })
);

router.get(
  '/:storeId/shopify-import/:jobId/items',
  ...admin,
  adminReadLimiter,
  wrap(async (req, res) => {
    const q = z
      .object({
        status: z.enum(['created', 'skipped', 'failed']).optional(),
        kind: z.enum(['product', 'collection', 'page', 'image']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().uuid().optional(),
      })
      .parse(req.query);
    res.json({
      success: true,
      data: await svc.listItems(req.params.storeId, req.params.jobId, q),
    });
  })
);

router.post(
  '/:storeId/shopify-import/:jobId/cancel',
  ...admin,
  writeLimiter,
  wrap(async (req, res) => {
    await svc.cancelJob(req.params.storeId, req.params.jobId);
    res.json({ success: true });
  })
);

router.post(
  '/:storeId/shopify-import/:jobId/publish',
  ...admin,
  writeLimiter,
  wrap(async (req, res) => {
    const body = publishBody.parse(req.body ?? {});
    res.json({
      success: true,
      data: await publishImport(req.params.storeId, req.params.jobId, body),
    });
  })
);

router.post(
  '/:storeId/shopify-import/:jobId/undo',
  ...admin,
  writeLimiter,
  wrap(async (req, res) => {
    res.json({ success: true, data: await undoImport(req.params.storeId, req.params.jobId) });
  })
);

export default router;
