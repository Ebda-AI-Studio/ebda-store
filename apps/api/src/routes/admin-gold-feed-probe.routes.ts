import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { requireMfaEnrolled } from '../middleware/require-mfa';
import { plannedRateLimit } from '../middleware/security';
import { probeGoldFeed } from '../services/gold-rate/feed/probe';
import logger from '../lib/logger';

/**
 * Operator probe of the automatic gold rate feed (PROD-READONLY-DRILL-1221, Ahmad).
 *   GET /admin/gold-feed-probe   asks every source once and returns, per source, ok or the safe reason code
 * super_admin + MFA only (authenticate -> MFA -> super_admin). Read-only: it never pages, never raises an alert, never writes a rate, an
 * audit row or any state, and never retries; it makes four outbound GETs. 6 calls per minute per user: each call costs four provider requests.
 */
const superAdmin = [authenticate, requireMfaEnrolled, authorize('super_admin')];

const probeLimiter = plannedRateLimit('gold-feed-probe', {
  windowMs: 60_000,
  max: 6,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many feed probes, wait a minute.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: req => `gold-feed-probe-${req.user?.userId ?? 'anon'}`,
});

export const adminGoldFeedProbeRoutes = Router();

adminGoldFeedProbeRoutes.get(
  '/gold-feed-probe',
  ...superAdmin,
  probeLimiter,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await probeGoldFeed();
      logger.info(
        {
          event: 'gold_feed_probe',
          canQuote: data.canQuote,
          failed: data.sources.filter(s => !s.ok).length,
        },
        'gold_feed_probe'
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);
