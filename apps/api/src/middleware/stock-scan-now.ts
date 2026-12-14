import type { NextFunction, Request, Response } from 'express';
import type { StockScanKind } from '../services/inventory/stock-scan-gate';
import { startStockScanNow } from '../services/inventory/stock-scan-now';
import { featureDisabledBody } from './feature-gate';

/** The handler of a "scan now" route, mounted after requireStoreAccess. Every rule is in `startStockScanNow`; this only answers. */
export function stockScanNow(kind: StockScanKind) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await startStockScanNow(kind, {
        storeId: req.params.storeId,
        userId: req.user?.userId,
        role: req.user?.role,
      });
      const { messageEn, messageAr } = result;
      const refuse = (status: number, code: string) =>
        res.status(status).json({
          success: false,
          error: { code, message: messageEn, details: { messageEn, messageAr } },
        });
      if (result.status === 'started') res.status(202).json({ data: { queued: true } });
      else if (result.status === 'already_ran') refuse(429, 'RATE_LIMITED');
      else if (result.status === 'forbidden') refuse(403, 'FORBIDDEN');
      else {
        const { feature, upgradeTo } = result.refusal;
        res
          .status(403)
          .json(featureDisabledBody(feature, upgradeTo ? { upgradeTo, messageEn, messageAr } : {}));
      }
    } catch (err) {
      next(err);
    }
  };
}
