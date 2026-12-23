/**
 * The time zone the orders app shows and filters in: the selected store's own, or Cairo when none is set (register 3812).
 * `StoreProvider` sets it from the signed-in user's store list.
 */
import {
  REGION,
  resolveStoreTimeZone,
  zonedDayEnd,
  zonedDayStart,
  zonedIsoDay,
} from '@ebda/shared';

let zone: string = REGION.timezone;

export function setStoreTimeZone(timeZone?: string | null): void {
  zone = resolveStoreTimeZone(timeZone);
}

export function storeTimeZone(): string {
  return zone;
}

/** `YYYY-MM-DD` of the store's day, `daysAgo` days back. */
export function storeDay(daysAgo = 0, now: Date = new Date()): string {
  // Count back from the middle of today's calendar date, so a clock change cannot skip a day.
  const noon = Date.parse(`${zonedIsoDay(now, zone)}T12:00:00Z`);
  return new Date(noon - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

/** The instants a picked pair of days starts and ends at on the store's clock. */
export function storeDayBounds(from: string, to: string): { startDate: Date; endDate: Date } {
  return { startDate: zonedDayStart(from, zone)!, endDate: zonedDayEnd(to, zone)! };
}
