import type { NextFunction, Request, Response } from 'express';
import { inngest } from '../lib/inngest/client';
import logger from '../lib/logger';
import { stockScanGate, type StockScanKind } from '../services/inventory/stock-scan-gate';
import { featureDisabledBody } from './feature-gate';
import { createScanNowLimiter } from './scan-now-limiter';

const EVENTS = {
  reorder: 'stock/reorder-scan-requested',
  'low-stock': 'stock/low-stock-scan-requested',
  deadstock: 'stock/deadstock-scan-requested',
} as const satisfies Record<StockScanKind, string>;

/**
 * The three steps of a "scan now" route, mounted in this order after requireStoreAccess: `allowed` (the same rule the job asks,
 * so nobody is told "running" for a scan that is then skipped, and a refusal never uses up the hour), `limiter`, `start`.
 */
export function stockScanNow(kind: StockScanKind) {
  const limiter = createScanNowLimiter(kind);

  async function allowed(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const gate = await stockScanGate(req.params.storeId, kind);
      if (gate.allowed) return next();
      const { feature, upgradeTo } = gate;
      res.status(403).json(
        featureDisabledBody(
          feature,
          upgradeTo
            ? {
                upgradeTo,
                messageEn: `This check is available on the ${upgradeTo.nameEn} plan.`,
                messageAr: `الفحص ده متاح في باقة ${upgradeTo.nameAr}.`,
              }
            : {}
        )
      );
    } catch (err) {
      next(err);
    }
  }

  async function start(req: Request, res: Response, next: NextFunction): Promise<void> {
    const { storeId } = req.params;
    try {
      await inngest.send({
        name: EVENTS[kind],
        data: { storeId, requestedBy: req.user?.userId },
      });
      res.status(202).json({ data: { queued: true } });
    } catch (err) {
      // Nothing started, so the owner gets the hour back. A super_admin never used it: their failure must not clear it.
      if (req.user?.role !== 'super_admin') {
        try {
          await limiter.resetKey(storeId);
        } catch (resetErr) {
          logger.warn({ err: resetErr, storeId, kind }, 'scan-now: could not give the hour back');
        }
      }
      next(err);
    }
  }

  return { allowed, limiter, start };
}
