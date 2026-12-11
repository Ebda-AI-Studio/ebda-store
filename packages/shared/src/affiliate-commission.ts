/**
 * Affiliate commission base (Ruling AFFILIATE-BASE-1, Ahmad 2026-12-01: "shipping is always separate").
 *
 * The commission is a percentage of the GOODS the shopper paid for, after discounts: `subtotal - discount`. It is NOT a
 * percentage of `order.total`, which also carries shipping, the COD fee, a payment link's custom `extraAmount` and
 * (when tax is added on top) VAT. Tax needs no branch here: with exclusive tax `subtotal` is already before tax, and with
 * tax-inclusive prices `subtotal` is gross, so the base stays "as charged" (Ruling M3-7).
 *
 * ONE function for BOTH paths: the Postgres branch of `AffiliateService.processCommission` and the StoreDO's
 * `affiliateCommission` op (which reads the order row itself, so the amount is server-computed where the money moves).
 * Zero imports on purpose: the Durable Object bundle imports this file by relative path. Integer piasters in, integer
 * piasters out. A reversal reads the stored commission, so it is on the same base by construction.
 */
function affiliateCommissionBaseMinor(order: {
  subtotal: number;
  discount?: number | null;
}): number {
  const subtotal = Number(order.subtotal) || 0;
  const discount = Number(order.discount ?? 0) || 0;
  return Math.max(0, subtotal - discount);
}

/** `round(base x rate / 100)` in integer piasters; a missing, negative or non-finite rate earns nothing. */
export function affiliateCommissionMinor(
  order: { subtotal: number; discount?: number | null },
  ratePercent: number
): number {
  if (!Number.isFinite(ratePercent) || ratePercent <= 0) return 0;
  return Math.round((affiliateCommissionBaseMinor(order) * ratePercent) / 100);
}
