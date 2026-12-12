import { freeOverAmount, minorToDecimalString, roundToMinor } from '@ebda/shared';
// Pure helpers shared by AreaRateEditor. Kept in a plain .ts module (no JSX)
// so they can be unit tested directly, without pulling in the client
// component's React/next-intl/@ebda/ui dependency graph.

export function majorToMinor(major: string): number {
  const n = parseFloat(major);
  if (isNaN(n) || n < 0) return 0;
  return roundToMinor(n);
}

/**
 * The price field of a stored rate. An area that is on with a price of 0 has FREE delivery and shows 0.00; an empty field
 * means "no price". An area that is off with 0 was never priced, so its field stays empty.
 */
export function feeFieldOf(rate: { deliveryFee: number; isActive: boolean }): string {
  return rate.deliveryFee > 0 || rate.isActive ? minorToDecimalString(rate.deliveryFee) : '';
}

/** The "free over" field of a stored rate: a stored 0 is no amount (`freeOverAmount`), so the field is empty. */
export function freeOverFieldOf(rate: { freeShippingThreshold: number | null }): string {
  const over = freeOverAmount(rate.freeShippingThreshold);
  return over === null ? '' : minorToDecimalString(over);
}

/** An open, priced area that is stored with "free over 0": it used to deliver for free and now charges its price. */
export function hasIgnoredFreeOver(rate: {
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: boolean;
}): boolean {
  const { freeShippingThreshold: over } = rate;
  return rate.isActive && rate.deliveryFee > 0 && over !== null && freeOverAmount(over) === null;
}

/** A written price of 0 (free delivery); an empty field is not free. */
export function isFreeFee(feeMajor: string): boolean {
  return feeMajor.trim() !== '' && Number(feeMajor) === 0;
}

/**
 * An area that is on but has no usable price: empty, below 0 or not a number. `majorToMinor` makes 0 of all three, so saving it
 * would deliver there for free without the owner having said so.
 */
export function isActiveWithoutFee(row: { isActive: boolean; feeMajor: string }): boolean {
  const fee = row.feeMajor.trim();
  return row.isActive && (fee === '' || !(Number(fee) >= 0));
}

/**
 * A typed amount that is none: a price below 0, or a "free over" that is not above 0. `majorToMinor` makes 0 of both, and "free
 * over 0" was free delivery on every order.
 */
export function hasBadAmount(row: { feeMajor: string; thresholdMajor: string }): boolean {
  const fee = row.feeMajor.trim();
  return (
    (fee !== '' && !(Number(fee) >= 0)) ||
    (row.thresholdMajor.trim() !== '' && majorToMinor(row.thresholdMajor) === 0)
  );
}

/** An area the store does not hold and the owner did not touch. Every other row is sent, so "Saved" is true for all of them. */
export function isUntouchedNewArea(row: {
  stored?: boolean;
  isActive: boolean;
  feeMajor: string;
  thresholdMajor: string;
}): boolean {
  return (
    !row.stored && !row.isActive && row.feeMajor.trim() === '' && row.thresholdMajor.trim() === ''
  );
}

export interface IncompleteRowCheckInput {
  /** DB id — present if the row was fetched from the server; absent if unsaved */
  id?: string;
  area: string;
  isActive: boolean;
  feeMajor: string;
}

/**
 * Brand-new custom zones/areas (never persisted — no `id`) that are still
 * inactive with no fee: nothing a shopper could order to. The save is blocked
 * and names the zones that need attention.
 */
export function getIncompleteNewRows<T extends IncompleteRowCheckInput>(customRows: T[]): T[] {
  return customRows.filter(row => !row.id && !row.isActive && majorToMinor(row.feeMajor) === 0);
}

/** A usable written price (a written 0 counts: free delivery). An empty or negative field is none. */
export function hasPrice(feeMajor: string): boolean {
  const fee = feeMajor.trim();
  return fee !== '' && Number(fee) >= 0;
}
