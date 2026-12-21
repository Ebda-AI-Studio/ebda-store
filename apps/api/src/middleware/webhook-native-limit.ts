import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { cfBindings, type CfBindings } from '../cf/bindings';
import logger from '../lib/logger';
import { recordRateLimited } from '../lib/rate-limit-telemetry';
import { sendAlert } from '../services/alerts.service';

/**
 * COST-LIMITS-1216: a flood limiter on the three inbound webhook mounts (`/api/v1/webhooks/*` payment providers, `/api/v1/webhooks/billing/*`,
 * `/api/v1/alerts/webhooks/*`). Until now they had none beyond the global one: every request touched the Durable Object / D1 before the
 * signature or token was even checked.
 *
 * Workers Rate Limiting bindings (an in-location check, about a millisecond, per Cloudflare location), keyed by source IP. The numbers are
 * deliberately far above any legitimate delivery rate: a payment gateway sends a handful of calls per second at most, a flash sale included.
 *
 * A throttled delivery is NEVER dropped silently and never answered 2xx: it gets 429 with `Retry-After`, which every gateway that retries treats as
 * "send it again", it is logged (provider path only, no body) and counted in the rate-limit summary. A throttled PAYMENT delivery also raises a
 * de-duplicated P1 operator alert (`sendAlert` throttles one per title per window), so it is never silent.
 * Recovery of a delivery that was throttled and not retried: a throttled delivery stores nothing, so the stuck-delivery sweeps cannot see it. What
 * recovers the order is a gateway retry where the gateway has one, the shopper's return to the shop (verify-on-return), the merchant's refresh
 * button, and `order-auto-cancel-unpaid`, which asks the gateway before it cancels (it runs daily on orders older than 2 days). A paid order can
 * therefore look unpaid for a while, but the money is not lost. The budget is sized so that this never triggers on real traffic.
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

/** One P1 per alert window for any throttled payment delivery (sendAlert de-duplicates by title). The title is a constant; the path carries no customer data. */
// pq-allow(unused-export): asserted by tests/unit/webhook-native-limit.test.ts
export const PAYMENT_THROTTLED_ALERT_TITLE = 'Payment webhook deliveries are being throttled';
/** Per isolate: a flood alerts once per window, so a rejected request costs no Durable Object call (sendAlert's own de-duplication takes a lock there). */
// Longer than the shared alert lock (5 min in alerts.service), which is taken a moment after this stamp: a local window equal to it could lapse while the lock is still held and skip a whole window.
const ALERT_WINDOW_MS = 5 * 60_000 + 30_000;
let lastAlertAt = 0;
function alertPaymentThrottled(path: string): void {
  const now = Date.now();
  if (now - lastAlertAt < ALERT_WINDOW_MS) return;
  lastAlertAt = now;
  // Row 3698: sendAlert RETURNS 'failed' (it never throws), so a `.catch` alone never saw a failed send and the stamp kept this isolate quiet
  // for the whole window with nothing delivered. A failed (or rejected) send re-arms the stamp, but only if no newer stamp replaced ours.
  const stamp = now;
  const rearm = () => {
    if (lastAlertAt === stamp) lastAlertAt = 0;
  };
  void sendAlert({
    level: 'p1',
    source: 'webhook.payment.throttled',
    title: PAYMENT_THROTTLED_ALERT_TITLE,
    body: `A payment-provider webhook delivery was answered 429 by the flood limiter (path ${path}). A gateway that does not retry may need the order checked by hand: a paid order can look unpaid until the shopper returns, the merchant refreshes, or the daily unpaid-order sweep asks the gateway.`,
  }).then(outcome => {
    if (outcome === 'failed') rearm();
  }, rearm);
}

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
        if (name === 'WEBHOOK_PAYMENT_LIMITER') alertPaymentThrottled(req.baseUrl);
        res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
        res.status(429).json(BODY);
      })
      .catch(() => next());
  };
}
