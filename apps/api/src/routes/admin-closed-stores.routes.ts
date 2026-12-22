import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { requireMfaEnrolled } from '../middleware/require-mfa';
import { z } from 'zod/v3';
import { adminReadLimiter, auditLogStrict } from '../middleware/security';
import { parseInput } from '../lib/parse-input';
import { listClosedStores } from '../services/closed-stores-admin.service';

/**
 * Super-admin closed-stores view, mounted at `/admin` BEFORE admin.routes.ts (own chain, like platform-tax.routes.ts):
 *
 *   GET /admin/closed-stores?page=N   closed (not yet purged) stores, 20 a page, with owner contact and earliest purge date
 *
 * Every successful read is recorded in the audit log (who, which page, how many rows; no owner data). If it cannot be recorded,
 * nothing is returned.
 *
 * Cross-store by design, so NO requireStoreAccess: authenticate → requireMfaEnrolled → authorize('super_admin'). The reads are the
 * platform D1 directory and the identity service (lib/identity-client), never a tenant table; the response carries named fields only.
 */
const router = Router();
// 25 pages of 20 cover the 500 closures the service dates
const query = z.object({ page: z.coerce.number().int().min(1).max(25).default(1) });

router.get(
  '/closed-stores',
  authenticate,
  requireMfaEnrolled,
  authorize('super_admin'),
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page } = parseInput(query, req.query);
      const data = await listClosedStores(page);
      await auditLogStrict({
        action: 'platform.closed_stores.viewed',
        userId: req.user!.userId,
        resourceType: 'platform',
        details: { page, shown: data.stores.length },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      // owner contact details: never cached by a shared cache
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
