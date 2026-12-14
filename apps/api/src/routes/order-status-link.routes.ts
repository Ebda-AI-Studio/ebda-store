import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import { storeOrigin } from '@ebda/shared';
import { authenticate, authorize } from '../middleware/auth';
import { requireStoreAccess } from '../middleware/store-access';
import { requirePermission } from '../middleware/rbac';
import { AppError } from '../middleware/error-handler';
import { storeDb } from '../lib/repo-factory';
import { adminReadLimiter } from '../middleware/security';
import { signOrderStatusLinkToken } from '../lib/order-status-link-token';

/**
 * The shopper's private status link for ONE order, for the message the owner sends by hand on WhatsApp.
 * Mounted under `/stores/:storeId/orders` (before the order router). Staff with `orders:read` only; the order must
 * belong to the URL's store (a foreign id is a 404, never a signed link). The link is the same signed, expiring, view-only
 * token the COD WhatsApp message already carries (WA-COD-V2-2): no personal data inside, 14 days, bound to this store and order.
 * When the signing secret is not set the answer is `url: null` and the message goes without a link.
 */
const router = Router({ mergeParams: true });

const guard = [
  authenticate,
  authorize('store_admin', 'super_admin', 'staff'),
  requireStoreAccess,
  requirePermission('orders:read'),
] as const;

/** GET /stores/:storeId/orders/:orderId/status-link -> { url: string | null } */
router.get(
  '/:orderId/status-link',
  ...guard,
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId } = req.params;
      const orderId = z.string().uuid().parse(req.params.orderId);
      const db = await storeDb(storeId);
      const order = await db.order.findUnique({
        where: { id: orderId, storeId },
        select: { id: true },
      });
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      const store = await db.store.findUnique({
        where: { id: storeId },
        select: { slug: true, domain: true },
      });
      if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
      let token: string | null = null;
      try {
        token = signOrderStatusLinkToken(storeId, orderId);
      } catch {
        token = null; // ORDER_STATUS_LINK_SECRET unset: no link
      }
      const origin = store.domain ? `https://${store.domain}` : storeOrigin(store.slug);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ success: true, data: { url: token ? `${origin}/o/${token}` : null } });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
