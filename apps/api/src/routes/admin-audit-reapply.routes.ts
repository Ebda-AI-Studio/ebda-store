import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import { authenticate, authorize } from '../middleware/auth';
import { requireMfaEnrolled } from '../middleware/require-mfa';
import { auditLog, plannedRateLimit } from '../middleware/security';
import { parseInput } from '../lib/parse-input';
import { reapplyParkedAuditRows } from '../services/audit-reapply';

/**
 * `POST /admin/audit-dead-letter/reapply` : what the P1 "Audit row could not be written" asks for. A dry run unless
 * `?apply=1`; `?id=<audit id>` for one row, else one page (`?cursor=` for the next). Never deletes a parked file.
 * super_admin + MFA only; 10 calls a minute per user; an audit row per call.
 */
const superAdmin = [authenticate, requireMfaEnrolled, authorize('super_admin')];

const reapplyLimiter = plannedRateLimit('audit-reapply', {
  windowMs: 60_000,
  max: 10,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many re-apply calls, wait a minute.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: req => `audit-reapply-${req.user?.userId ?? 'anon'}`,
});

const query = z.object({
  apply: z.enum(['0', '1']).optional(),
  id: z.string().uuid().optional(),
  cursor: z.string().max(2048).optional(),
});

export const adminAuditReapplyRoutes = Router();

adminAuditReapplyRoutes.post(
  '/reapply', // mounted at /admin/audit-dead-letter
  ...superAdmin,
  reapplyLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = parseInput(query, req.query);
      const data = await reapplyParkedAuditRows({
        apply: q.apply === '1',
        id: q.id,
        cursor: q.cursor,
      });
      await auditLog({
        action: 'audit_dead_letter.reapply',
        userId: req.user!.userId,
        resourceType: 'setting',
        resourceId: 'audit-dead-letter',
        details: {
          apply: data.apply,
          rows: data.items.map(i => ({ auditId: i.id, outcome: i.outcome })),
        },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);
