/**
 * The alerts a courier-remittance re-post raises (Rulings PAYOUT-COD-1, -4, -5), shared by the import service and the
 * nightly close so both say the same thing. Counts, carriers and amounts only, never row content. Each alert fires on a
 * CHANGE (the DO remembers what it last reported), so nothing repeats every night.
 */
import { formatMoney } from '@ebda/shared';
import { sendAlert } from '../../services/alerts.service';

interface RepostReport {
  stillPending: number;
  skipped: string[];
  courierPayableChanged: Array<{ carrier: string; amount: number }>;
  beforeCutover: Array<{ carrier: string; lines: number; gross: number; fee: number }>;
  beforeCutoverChanged: boolean;
}

export async function alertCodRepost(
  store: { id: string; name: string; slug?: string },
  r: RepostReport
): Promise<void> {
  const base = { scope: 'store' as const, store };
  if (r.stillPending > 0)
    await sendAlert({
      ...base,
      level: 'p1',
      source: 'cron.cod-remittance-repost',
      title: `Courier remittance lines not in the ledger — ${store.name}`,
      body: `${r.stillPending} remittance line(s) are still not in the ledger after the re-post (${r.skipped.join(', ')}).`,
    });
  if (r.beforeCutoverChanged)
    await sendAlert({
      ...base,
      level: 'info',
      source: 'cod.remittance.before.cutover',
      title: `Courier statement lines from before the ledger started — ${store.name}`,
      body: `Recorded but NOT posted (accounting was off or the line predates the ledger cutover): ${r.beforeCutover
        .map(c => `${c.carrier} ${c.lines} line(s), ${formatMoney(c.gross, 'en')} collected`)
        .join('; ')}.`,
    });
  if (r.courierPayableChanged.length > 0)
    await sendAlert({
      ...base,
      level: 'info',
      source: 'cron.cod-courier-payable',
      title: `Courier payable changed — ${store.name}`,
      body: `Courier fees exceeded collected cash; the store owes: ${r.courierPayableChanged
        .map(c => `${c.carrier} ${formatMoney(c.amount, 'en')}`)
        .join(', ')}. Clear it when the courier deducts it from a payout.`,
    });
}

/** The nightly sweep of receipts parked on 2170 (Rule 19: what an order's open 1020 cannot absorb is clamped and REPORTED). */
export async function alertCodParked(
  store: { id: string; name: string; slug?: string },
  r: { failed: Array<{ orderId: string; code: string }>; parked: number; parkedChanged: boolean }
): Promise<void> {
  const base = { scope: 'store' as const, store };
  if (r.failed.length > 0)
    await sendAlert({
      ...base,
      level: 'p1',
      source: 'cron.cod-parked-receipts',
      title: `Courier receipts could not be applied — ${store.name}`,
      body: `${r.failed.length} paid order(s) have a courier receipt parked on Unapplied Settlement Receipts that could not be cleared (${[...new Set(r.failed.map(f => f.code))].join(', ')}).`,
    });
  if (r.parkedChanged)
    await sendAlert({
      ...base,
      level: 'info',
      source: 'cron.cod-parked-receipts',
      title: `Courier receipts waiting for an order — ${store.name}`,
      body: `${formatMoney(r.parked, 'en')} is parked on Unapplied Settlement Receipts (no paid order with an open COD receivable to clear it yet).`,
    });
}
