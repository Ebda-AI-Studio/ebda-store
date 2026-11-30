import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, customerUserId, rejectImpersonated } from '../middleware/auth';
import { requireCustomerStoreMatch } from '../middleware/customer-store-match';
import { auditLog, writeLimiter } from '../middleware/security';
import { OrderService } from '../services/order.service';

/**
 * The signed-in shopper's own order actions, mounted at `/stores/:storeId/my-orders`.
 *
 * WHY HERE AND NOT UNDER `/public` (Ruling T01-CANCEL-1): a credentialed WRITE under `/public` skips the path-prefix controls
 * (`restrictPlatformOnlyOrigins`) and sits in the `/public/` branch of `csrfProtection`. Shopper writes live under
 * `/stores/:storeId/...` like the returns and reviews routes: `authenticate` (a customer token is bound to its own store origin,
 * Ruling CORS-TB-1), `requireCustomerStoreMatch` (the token's store must be the URL's store), then the global `csrfProtection`
 * (cookie session from a store origin needs the bound CSRF token; Bearer is immune) with the storefront path named in
 * `STOREFRONT_ALLOWED_STORE_PATHS`.
 */
const router = Router({ mergeParams: true });

// POST /stores/:storeId/my-orders/:orderId/cancel - the shopper cancels their own pending, unpaid COD order.
// Customer-only (a guest has no account to prove ownership; they contact the store). Another customer's order is a 404.
router.post(
  '/:orderId/cancel',
  authenticate,
  requireCustomerStoreMatch,
  rejectImpersonated,
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId, orderId } = req.params;
      const customerId = customerUserId(req);
      if (!customerId) {
        res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Customer account required' },
        });
        return;
      }
      const outcome = await OrderService.customerCancel(storeId, orderId, customerId);
      if (outcome.changed) {
        await auditLog({
          action: 'order.cancelled_by_customer',
          userId: customerId,
          resourceType: 'order',
          resourceId: orderId,
          details: { newStatus: 'cancelled' },
          ip: req.ip,
          userAgent: req.headers['user-agent'],
        });
      }
      res.json({ success: true, data: outcome });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
