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
