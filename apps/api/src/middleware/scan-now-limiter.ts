import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { makeRateLimitStore, rateLimitRedisClient } from './security';
import { withoutLimitPlan } from './limit-plan';

const AGAIN_LATER = {
  messageEn: 'This check already ran in the last hour. Try again later.',
  messageAr: 'الفحص ده اشتغل في آخر ساعة. جرّب تاني بعد شوية.',
};

/**
 * "Scan now" budget: one on-demand stock scan per scan kind per store per hour. A scan goes over the whole catalogue (and the
 * reorder one asks the AI for reasons), so the owner's button is limited; super_admin (the override) is not. Mount it AFTER
 * requireStoreAccess and the plan check: a refused call must never use up the hour (and a scan that could not start gives it back,
 * stock-scan-now.ts). Skipped under vitest like every limiter here (a test that needs a 429 passes its own `skip`). A counter
 * failure fails OPEN: a scan is safe to run twice.
 */
export function createScanNowLimiter(
  kind: 'reorder' | 'low-stock' | 'deadstock',
  opts?: { skip?: (req: Request) => boolean }
) {
  return withoutLimitPlan(
    rateLimit({
      store: makeRateLimitStore(rateLimitRedisClient, `scan-now-${kind}`),
      windowMs: 60 * 60 * 1000,
      max: 1,
      message: {
        success: false,
        error: { code: 'RATE_LIMITED', message: AGAIN_LATER.messageEn, details: AGAIN_LATER },
      },
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      skip:
        opts?.skip ??
        ((req: Request) =>
          process.env.NODE_ENV === 'test' ||
          process.env.VITEST === 'true' ||
          req.user?.role === 'super_admin'),
      keyGenerator: (req: Request) => String(req.params.storeId ?? 'nostore'),
    }),
    'skips super_admin by req.user (set by authenticate, after the request-level prefetch)'
  );
}
