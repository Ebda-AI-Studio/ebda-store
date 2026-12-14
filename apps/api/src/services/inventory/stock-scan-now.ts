import type { Options } from 'express-rate-limit';
import { inngest } from '../../lib/inngest/client';
import logger from '../../lib/logger';
import { makeRateLimitStore, rateLimitRedisClient } from '../../middleware/security';
import { stockScanGate, type StockScanKind, type StockScanRefusal } from './stock-scan-gate';

const EVENTS = {
  reorder: 'stock/reorder-scan-requested',
  'low-stock': 'stock/low-stock-scan-requested',
  deadstock: 'stock/deadstock-scan-requested',
} as const satisfies Record<StockScanKind, string>;

/** One on-demand scan per kind, store and hour: a scan goes over the whole catalogue, and the reorder one asks the AI for reasons. */
const PER_HOUR = 1;
function hourOf(kind: StockScanKind) {
  const store = makeRateLimitStore(rateLimitRedisClient, `scan-now-${kind}`);
  store.init?.({ windowMs: 60 * 60 * 1000, limit: PER_HOUR } as Options);
  return store;
}
let hours: Record<StockScanKind, ReturnType<typeof hourOf>> | undefined;
const hourStore = (kind: StockScanKind) =>
  (hours ??= {
    reorder: hourOf('reorder'),
    'low-stock': hourOf('low-stock'),
    deadstock: hourOf('deadstock'),
  })[kind];

/** Takes this store's hour. A counter failure lets the scan run: it is safe to run twice. */
async function takeHour(storeId: string, kind: StockScanKind): Promise<boolean> {
  try {
    return (await hourStore(kind).increment(storeId)).totalHits <= PER_HOUR;
  } catch (err) {
    logger.warn({ err, storeId, kind }, 'scan-now: could not count the hour');
    return true;
  }
}

interface Message {
  messageEn: string;
  messageAr: string;
}
type ScanNowResult =
  | ({ status: 'started' } & Message)
  | ({ status: 'forbidden' } & Message)
  | ({ status: 'already_ran' } & Message)
  | ({ status: 'not_available'; refusal: StockScanRefusal } & Message);

/**
 * "Scan now", for the button's route AND the assistant's tool: who may (the owner; a super admin is not limited), the rule the job
 * asks too, then the hour. In that order, so a refusal never uses up the hour. `storeId` is the membership-checked store of the
 * request or of the conversation, never a value the caller or the model typed.
 */
export async function startStockScanNow(
  kind: StockScanKind,
  by: { storeId: string; userId?: string; role?: string }
): Promise<ScanNowResult> {
  const { storeId, userId, role } = by;
  if (role !== 'store_admin' && role !== 'super_admin')
    return {
      status: 'forbidden',
      messageEn: 'Only the store owner can start this check.',
      messageAr: 'صاحب المتجر بس هو اللي يقدر يشغّل الفحص ده.',
    };

  const gate = await stockScanGate(storeId, kind);
  if (!gate.allowed) {
    const plan = gate.upgradeTo;
    return {
      status: 'not_available',
      refusal: gate,
      messageEn: plan
        ? `This check is available on the ${plan.nameEn} plan.`
        : 'This check is not on for your store.',
      messageAr: plan ? `الفحص ده متاح في باقة ${plan.nameAr}.` : 'الفحص ده مش شغال في متجرك.',
    };
  }

  const limited = role !== 'super_admin';
  if (limited && !(await takeHour(storeId, kind)))
    return {
      status: 'already_ran',
      messageEn: 'This check already ran in the last hour. Try again later.',
      messageAr: 'الفحص ده اشتغل في آخر ساعة. جرّب تاني بعد شوية.',
    };

  try {
    await inngest.send({ name: EVENTS[kind], data: { storeId, requestedBy: userId } });
  } catch (err) {
    // Nothing started, so the owner gets the hour back. A super_admin never used it: their failure must not clear it.
    if (limited) {
      try {
        await hourStore(kind).resetKey(storeId);
      } catch (resetErr) {
        logger.warn({ err: resetErr, storeId, kind }, 'scan-now: could not give the hour back');
      }
    }
    throw err;
  }
  return {
    status: 'started',
    messageEn: 'The check is running in the background.',
    messageAr: 'الفحص اشتغل وشغّال في الخلفية.',
  };
}
