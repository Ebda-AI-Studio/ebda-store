import { minorToDecimalString, roundToMinor } from '@ebda/shared';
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

export interface IncompleteRowCheckInput {
  /** DB id — present if the row was fetched from the server; absent if unsaved */
  id?: string;
  area: string;
  isActive: boolean;
  feeMajor: string;
}

/**
 * Brand-new custom zones/areas (never persisted — no `id`) that are still
 * inactive with no fee. `AreaRateEditor`'s `submitAddArea`/`submitAddLoc`
 * default `isActive` to `feeMajor !== ''`, so adding a zone without a fee
 * creates exactly this row. `handleSave`'s bulk-payload builder silently
 * filters rows matching `!isActive && fee === 0` — for these unsaved rows
 * that means the merchant's new zone never reaches the server, even though
 * the save reports success. Use this to block that save and tell the
 * merchant which zones need attention.
 */
export function getIncompleteNewRows<T extends IncompleteRowCheckInput>(customRows: T[]): T[] {
  return customRows.filter(row => !row.id && !row.isActive && majorToMinor(row.feeMajor) === 0);
}
