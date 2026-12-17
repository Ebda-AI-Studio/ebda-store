import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { cfBindings, type CfBindings } from '../cf/bindings';
import logger from '../lib/logger';
import { recordRateLimited } from '../lib/rate-limit-telemetry';

/**
 * COST-LIMITS-1216: a flood limiter on the three inbound webhook mounts (`/api/v1/webhooks/*` payment providers, `/api/v1/webhooks/billing/*`,
 * `/api/v1/alerts/webhooks/*`). Until now they had none beyond the global one: every request touched the Durable Object / D1 before the
 * signature or token was even checked.
 *
 * Workers Rate Limiting bindings (an in-location check, about a millisecond, per Cloudflare location), keyed by source IP. The numbers are
 * deliberately far above any legitimate delivery rate: a payment gateway sends a handful of calls per second at most, a flash sale included.
 *
 * A throttled delivery is NEVER dropped silently and never answered 2xx: it gets 429 with `Retry-After`, which every gateway that retries treats as
 * "send it again", it is logged (provider path only, no body) and counted in the rate-limit summary. A gateway that does not retry a failed
 * delivery (Paymob documents none) is covered by the payment reconcile sweeps (`payment-webhook-stuck-sweep`, `payments-reconcile`) and the
 * shopper-side refresh: the budget is sized so that this never triggers on real traffic.
 * A missing binding or a binding error lets the request through (the global limiter, the signature check and the token still apply): a limiter
 * outage must never block a payment confirmation.
 */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export type WebhookLimiterName =
  | 'WEBHOOK_PAYMENT_LIMITER'
  | 'WEBHOOK_BILLING_LIMITER'
  | 'WEBHOOK_ALERT_LIMITER';

const BODY = {
  success: false,
  error: { code: 'RATE_LIMITED', message: 'Too many webhook deliveries; retry shortly.' },
};
const RETRY_AFTER_SECONDS = '30';

export function webhookNativeLimit(name: WebhookLimiterName, scope: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const binding = (cfBindings() as CfBindings | undefined)?.[name];
    const ip = req.ip ? ipKeyGenerator(req.ip) : null;
    if (!binding || !ip) return next();
    binding
      .limit({ key: `${scope}:${ip}` })
      .then(r => {
        if (r.success) return next();
        recordRateLimited(`rl:webhook-${scope}:`);
        logger.warn({ scope, path: req.baseUrl }, '[webhook] delivery throttled, answered 429');
        res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
        res.status(429).json(BODY);
      })
      .catch(() => next());
  };
}
