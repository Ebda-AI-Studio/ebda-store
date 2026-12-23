/**
 * The activity record of a manual wallet adjustment, written once however often the request is repeated.
 *
 * The money lands first (its own idempotency key), the record after it: a request that stopped in between left the balance right
 * and no record. The record's id is fixed by the ledger entry, so the first request and any repeat write the same row. Records
 * written before the id was fixed carry a random one, so a repeat looks for the entry's record first.
 */
import { fixedAuditId } from '../lib/fixed-audit-id';
import logger from '../lib/logger';
import { auditLog } from '../middleware/security';
import type { ApplyEntryResult } from './wallet.service';

const ACTION = 'customer.wallet.adjusted';
/** Past the audit log's retention the record may be archived already: a repeat that old writes nothing. */
const MAX_AGE_MS = 90 * 86_400_000;
/** The ledger's clock and the audit writer's clock are two machines. */
const CLOCK_SLACK_MS = 60_000;

async function alreadyRecorded(entry: ApplyEntryResult['entry']): Promise<boolean> {
  try {
    const { storeDb } = await import('../lib/repo-factory.js');
    const db = (await storeDb(entry.storeId)) as unknown as {
      auditLog: { findMany(a: unknown): Promise<Array<{ details: unknown }>> };
    };
    const rows = await db.auditLog.findMany({
      where: {
        storeId: entry.storeId,
        action: ACTION,
        resourceId: entry.customerId,
        createdAt: { gte: new Date(entry.createdAt.getTime() - CLOCK_SLACK_MS) },
      },
      select: { details: true },
    });
    return rows.some(r => (r.details as { entryId?: unknown } | null)?.entryId === entry.id);
  } catch (err) {
    // the fixed id still keeps the new record single; a missing record is worse than a second one for an old entry
    logger.warn({ err, entryId: entry.id }, '[wallet] adjustment record not readable, writing it');
    return false;
  }
}

export async function recordWalletAdjustment(
  { entry, replayed }: ApplyEntryResult,
  by: { userId: string; ip?: string; userAgent?: string }
): Promise<void> {
  if (replayed) {
    if (Date.now() - entry.createdAt.getTime() > MAX_AGE_MS) return;
    if (await alreadyRecorded(entry)) return;
  }
  // who moved the money, not who repeated the request
  const actorId = entry.actorId ?? by.userId;
  await auditLog({
    id: fixedAuditId(ACTION, entry.id),
    createdAt: entry.createdAt.getTime(),
    action: ACTION,
    userId: actorId,
    storeId: entry.storeId,
    resourceType: 'customer_wallet',
    resourceId: entry.customerId,
    details: {
      entryId: entry.id,
      amount: entry.amount,
      note: entry.note,
      balanceAfter: entry.balanceAfter,
    },
    ...(actorId === by.userId ? { ip: by.ip, userAgent: by.userAgent } : {}),
  });
}
