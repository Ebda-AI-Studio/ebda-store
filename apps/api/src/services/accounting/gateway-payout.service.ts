/**
 * Card-company payout import (register row 629): file -> payouts -> one ledger section per payout, on the store's own database.
 * It records deposits that already happened and moves no money. The rules live in packages/repo/src/do/gateway-payouts.ts.
 */
import { AppError } from '../../middleware/error-handler';
import { storeStock, type StockClient } from '../../lib/repo-factory';
import {
  parseSettlementFile,
  SettlementFileError,
  type SettlementProvider,
} from '../../lib/accounting/gateway-settlement-parser';
import { sendAlert } from '../alerts.service';

type ImportedPayout = Awaited<ReturnType<StockClient['importGatewayPayout']>>;

async function books(storeId: string): Promise<StockClient> {
  const stock = await storeStock(storeId);
  if (!stock)
    throw new AppError(409, 'PAYOUTS_UNSUPPORTED', 'This store has no card payout ledger');
  return stock;
}

export async function importGatewayPayouts(
  storeId: string,
  a: {
    provider: SettlementProvider;
    csv: string;
    /** held payouts the merchant confirmed one by one as another deposit, each for the reason that was shown */
    confirmSeparate: Array<{
      payoutRef: string;
      reason: 'possible_manual_entry' | 'possible_duplicate';
    }>;
    userId: string | undefined;
  }
): Promise<{ format: string; formatVerified: boolean; payouts: ImportedPayout[] }> {
  const stock = await books(storeId);
  let file: ReturnType<typeof parseSettlementFile>;
  try {
    file = parseSettlementFile(a.csv, a.provider, new Date());
  } catch (e) {
    if (e instanceof SettlementFileError) throw new AppError(422, e.code, e.message);
    throw e;
  }
  const payouts: ImportedPayout[] = [];
  // One payout, one section: a payout that fails to post is held by itself. Oldest first, so the caps are used in the order the
  // money came. A request that stops half way is finished by sending the same file again.
  for (const p of [...file.payouts].sort((x, y) => x.payoutDate.getTime() - y.payoutDate.getTime()))
    payouts.push(
      await stock.importGatewayPayout({
        provider: a.provider,
        payoutRef: p.payoutRef,
        payoutDate: p.payoutDate,
        currency: p.currency,
        reportedNet: p.reportedNet,
        contentHash: p.contentHash,
        format: file.format,
        formatVerified: file.verified,
        confirmSeparate: a.confirmSeparate
          .filter(c => c.payoutRef === p.payoutRef)
          .map(c => c.reason),
        userId: a.userId ?? null,
        lines: p.lines,
      })
    );
  alertPayouts(storeId, a.provider, payouts);
  return { format: file.format, formatVerified: file.verified, payouts };
}

/** Counts, piastres and codes only: never a reference or any other cell of the file. */
function alertPayouts(storeId: string, provider: string, payouts: readonly ImportedPayout[]): void {
  const store = { id: storeId, name: storeId };
  const held = payouts.filter(p => p.outcome === 'held');
  if (held.length)
    void sendAlert({
      level: held.some(p => p.holdReason === 'post_failed') ? 'p1' : 'info',
      scope: 'store',
      store,
      source: 'gateway.payout.held',
      title: 'Card payout saved but NOT in the ledger',
      body:
        `${held.length} ${provider} payout(s) are saved with every line but not posted ` +
        `(${[...new Set(held.map(p => (p.errorCode ? `${p.holdReason} ${p.errorCode}` : p.holdReason)))].join(', ')}). ` +
        `Fix the cause and import the same file again, or undo the import.`,
    });
  const conflicts = payouts.filter(p => p.outcome === 'conflict').length;
  if (conflicts)
    void sendAlert({
      level: 'info',
      scope: 'store',
      store,
      source: 'gateway.payout.conflict',
      title: 'Card payout imported before with other content',
      body: `${conflicts} ${provider} payout(s) are already saved with different lines. Nothing was changed. Undo the first import, then import the new file.`,
    });
  const posted = payouts.filter(p => p.outcome === 'posted');
  const sum = (k: 'unappliedCredit' | 'unappliedDebit' | 'shortfall') =>
    posted.reduce((s, p) => s + p[k], 0);
  const credit = sum('unappliedCredit');
  const debit = sum('unappliedDebit');
  const shortfall = sum('shortfall');
  if (credit || debit || shortfall)
    void sendAlert({
      level: 'info',
      scope: 'store',
      store,
      source: 'gateway.payout.unapplied',
      title: 'Card payout has money the books cannot explain',
      body:
        `${provider}, in piastres: ${credit} received with no open sale, ${debit} taken with no booked refund, ` +
        `${shortfall} below zero. It is on 2170 Unapplied Settlement Receipts, both sides kept apart, for review.`,
    });
}

export async function undoGatewayPayout(
  storeId: string,
  payoutId: string,
  reason: string,
  userId: string | undefined
) {
  return (await books(storeId)).undoGatewayPayout({ payoutId, reason, userId: userId ?? null });
}

export async function settleGatewayPayoutLine(
  storeId: string,
  a: {
    payoutId: string;
    lineId: string;
    as: 'booked' | 'loss';
    reason: string;
    userId: string | undefined;
  }
) {
  return (await books(storeId)).settleGatewayPayoutLine({ ...a, userId: a.userId ?? null });
}

export async function unsettleGatewayPayoutLine(
  storeId: string,
  a: { payoutId: string; lineId: string; reason: string; userId: string | undefined }
) {
  return (await books(storeId)).unsettleGatewayPayoutLine({ ...a, userId: a.userId ?? null });
}

export async function listGatewayPayouts(storeId: string, a: { limit?: number; offset?: number }) {
  return (await books(storeId)).listGatewayPayouts(a);
}

export async function gatewayPayoutLines(storeId: string, payoutId: string, onlyReview: boolean) {
  return (await books(storeId)).gatewayPayoutLines({ payoutId, onlyReview });
}
