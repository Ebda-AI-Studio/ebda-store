import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { plannedRateLimit } from './security';
import { publicTenantKey } from './public-limiter-keys';

/**
 * The public storefront writes that had no limiter of their own: affiliate application, loyalty join, push subscribe and
 * unsubscribe. None of them is a step of placing an order, and each route has its own counter, so filling one never spends
 * another's, or the cart or checkout budget. 60 a minute per route, store and address: a shopper sends one, and a campaign or a stand puts many people
 * behind one shared address, so it takes more than 60 of them at the same store inside one minute.
 */
// pq-allow(unused-export): test seam, tests/unit/public-write-limiters.test.ts builds limiters with the test skip off
export function createPublicFormLimiter(form: string, skip?: (req: Request) => boolean) {
  return plannedRateLimit(`public-form-${form}`, {
    windowMs: 60 * 1000,
    max: 60,
    message: {
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests, please slow down.' },
    },
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    skip: skip ?? (() => process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
    keyGenerator: req => `${publicTenantKey(req)}|${ipKeyGenerator(req.ip ?? '', 56) || 'noip'}`,
  });
}

export const affiliateApplyLimiter = createPublicFormLimiter('affiliate-apply');
export const loyaltyJoinLimiter = createPublicFormLimiter('loyalty-join');
export const pushSubscribeLimiter = createPublicFormLimiter('push-subscribe');
export const pushUnsubscribeLimiter = createPublicFormLimiter('push-unsubscribe');
