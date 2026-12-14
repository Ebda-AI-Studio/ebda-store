/**
 * The page the nightly refund-over-charge reconcile raises (MONEY-FACT-STORE-1 follow-up, canon M13). ONE P1 per store per
 * night, and only for an overshoot that is NEW or CHANGED since it was last reported (the DO remembers the reported amount);
 * an unchanged one never pages again, it only shows in the job's digest line. Order numbers and amounts, no customer data.
 */
import { formatMoney } from '@ebda/shared';
import { sendAlert } from '../../services/alerts.service';

interface RefundOverFindingView {
  orderNumber: string;
  level: 'payment' | 'order';
  overMinor: number;
  chargedMinor: number;
  refundedMinor: number;
}

/** Orders named in one page; the rest is a count. */
export const OVERCHARGE_ALERT_SHOWN = 10;

export async function alertRefundOvercharge(
  store: { id: string; name: string; slug?: string },
  shown: RefundOverFindingView[],
  total: number
): Promise<void> {
  const lines = shown.map(
    c =>
      `#${c.orderNumber} (${c.level}): refunded ${formatMoney(c.refundedMinor, 'en')} on ${formatMoney(c.chargedMinor, 'en')} ${c.level === 'payment' ? 'charged' : 'paid'}, ${formatMoney(c.overMinor, 'en')} over`
  );
  const more = total > shown.length ? `; and ${total - shown.length} more` : '';
  const outcome = await sendAlert({
    scope: 'store',
    store,
    level: 'p1',
    source: 'cron.refund-overcharge',
    title: `Refunds beyond what was charged — ${store.name}`,
    body: `${total} order(s) have refunds above the amount paid (recorded in full, nothing was blocked): ${lines.join('; ')}${more}. Reconcile with the provider.`,
  });
  // `sendAlert` reports a failed send, it does not throw: throw here, so the job step sends this page again
  if (outcome === 'failed') throw new Error('refund-overcharge page was not delivered');
}

const SHOWN_STORES = 20;

/**
 * ONE low-priority alert per night naming the stores whose sweep errored or never ran (null / thrown). A silent failed sweep
 * must not read as "no overshoot" (unknown is not empty). Store ids only, no merchant data.
 */
export async function alertRefundSweepIncomplete(storeIds: string[]): Promise<void> {
  if (storeIds.length === 0) return;
  const shown = storeIds.slice(0, SHOWN_STORES).join(', ');
  const more = storeIds.length > SHOWN_STORES ? `; and ${storeIds.length - SHOWN_STORES} more` : '';
  await sendAlert({
    scope: 'platform',
    level: 'info',
    source: 'cron.refund-overcharge',
    title: 'Refund over-charge sweep incomplete',
    body: `${storeIds.length} store(s) were NOT fully checked tonight (the sweep errored or did not run), so "no overshoot" is unknown for them: ${shown}${more}.`,
  });
}
