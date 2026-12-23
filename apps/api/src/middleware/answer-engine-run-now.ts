import type { NextFunction, Request, Response } from 'express';
import type { Options } from 'express-rate-limit';
import { inngest } from '../lib/inngest/client';
import logger from '../lib/logger';
import { assertStoreAiEnabled } from '../lib/store-ai-switch';
import { makeRateLimitStore, rateLimitRedisClient } from './security';

/**
 * "Check now" for the answer-engine page: sends the event the Monday scan / daily GSC ingest
 * already listen for. Store owner (once an hour per store and check) or super_admin (not limited).
 * Mounted after authenticate + requireStoreAccess + requireFeature('answer_engine_insights'); the
 * job itself applies the plan gate. The scan spends AI, so it obeys the merchant's AI switch exactly as the weekly cron does
 * (a store with the switch off is refused here, before the hour is counted).
 */
type AnswerEngineRunKind = 'scan' | 'gsc';

const EVENTS = {
  scan: 'answer-engine/scan-requested',
  gsc: 'gsc/ingest-requested',
} as const satisfies Record<AnswerEngineRunKind, string>;

const PER_HOUR = 1;
const stores: Partial<Record<AnswerEngineRunKind, ReturnType<typeof makeRateLimitStore>>> = {};
function hourStore(kind: AnswerEngineRunKind) {
  if (!stores[kind]) {
    const s = makeRateLimitStore(rateLimitRedisClient, `answer-engine-run-now-${kind}`);
    s.init?.({ windowMs: 60 * 60 * 1000, limit: PER_HOUR } as Options);
    stores[kind] = s;
  }
  return stores[kind]!;
}

/** A failed hour counter lets the run through (answers true): both jobs are safe to run twice. */
async function takeHour(storeId: string, kind: AnswerEngineRunKind): Promise<boolean> {
  try {
    return (await hourStore(kind).increment(storeId)).totalHits <= PER_HOUR;
  } catch (err) {
    logger.warn({ err, storeId, kind }, 'answer-engine run-now: could not count the hour');
    return true;
  }
}

/** A scan whose call was refused or threw gives the owner the hour back. */
export async function releaseScanHour(storeId: string): Promise<void> {
  try {
    await hourStore('scan').resetKey(storeId);
  } catch (err) {
    logger.warn({ err, storeId }, 'answer-engine run-now: could not give the hour back');
  }
}

export function answerEngineRunNow(kind: AnswerEngineRunKind) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { storeId } = req.params;
      const role = req.user?.role;
      if (role !== 'store_admin' && role !== 'super_admin') {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only the store owner can start this check.',
            details: {
              messageEn: 'Only the store owner can start this check.',
              messageAr: 'صاحب المتجر بس هو اللي يقدر يشغّل الفحص ده.',
            },
          },
        });
        return;
      }
      if (kind === 'scan') await assertStoreAiEnabled(storeId);
      const limited = role !== 'super_admin';
      if (limited && !(await takeHour(storeId, kind))) {
        res.status(429).json({
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'This check already ran in the last hour. Try again later.',
            details: {
              messageEn: 'This check already ran in the last hour. Try again later.',
              messageAr: 'الفحص ده اشتغل في آخر ساعة. جرّب تاني بعد شوية.',
            },
          },
        });
        return;
      }
      try {
        await inngest.send({ name: EVENTS[kind], data: { storeId } });
      } catch (err) {
        // Nothing started: the owner gets the hour back.
        if (limited)
          await hourStore(kind)
            .resetKey(storeId)
            ?.catch?.(() => undefined);
        throw err;
      }
      res.status(202).json({ data: { queued: true } });
    } catch (err) {
      next(err);
    }
  };
}
