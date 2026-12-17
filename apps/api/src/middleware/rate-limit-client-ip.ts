import type { NextFunction, Request, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { runWithClientIp } from '../cf/rate-limit-store';

/**
 * Puts the request's client address (IPv6 collapsed to its /64, as the limiters do) in scope for the rest of the request, so a cost-bearing limiter
 * that cannot read its counter keys its small degraded allowance on the address and not on a value the caller chooses (cf/rate-limit-store.ts).
 * A request with no address passes through untouched.
 */
export function rateLimitClientIp(req: Request, _res: Response, next: NextFunction): void {
  const ip = req.ip ? ipKeyGenerator(req.ip) : '';
  if (!ip) return next();
  runWithClientIp(ip, () => next());
}
