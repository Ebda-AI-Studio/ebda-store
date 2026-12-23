/**
 * The ONE time zone the admin shows, picks and filters times in: the store's own, or Cairo when none is set (register 3812).
 * The printed receipt uses the same rule. The store layout sets it; platform pages and a viewer who cannot read the store
 * (staff) stay on Cairo. `tests/unit/admin-times-in-store-zone.test.ts` rejects a date format that bypasses it.
 */
import {
  REGION,
  localDayRange,
  resolveStoreTimeZone,
  zonedClock,
  zonedDayEnd,
  zonedDayStart,
  zonedIsoDay,
  zonedLocalToUtc,
  type ReportRange,
} from '@ebda/shared';

let zone: string = REGION.timezone;

export function setStoreTimeZone(timeZone?: string | null): void {
  zone = resolveStoreTimeZone(timeZone);
}

export function storeTimeZone(): string {
  return zone;
}

/**
 * The calendar day and clock time of an instant on the store's clock, as a `Date` whose LOCAL fields carry them: day presets
 * and the date picker work on local fields, whatever the browser's zone.
 */
export function storeWallDate(instant: Date = new Date()): Date {
  const [y, m, d] = zonedIsoDay(instant, zone).split('-').map(Number);
  const [h, min] = zonedClock(instant, zone).split(':').map(Number);
  return new Date(y, m - 1, d, h, min);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The instant a picked wall date (local fields) and `HH:mm` happen on the store's clock. */
function fromStoreWall(day: Date, hhmm: string): Date {
  // A half-typed year (202) must still be four digits, or the date is invalid and `toISOString` throws.
  const year = String(day.getFullYear()).padStart(4, '0');
  const iso = `${year}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  return zonedLocalToUtc(iso, hhmm, zone) ?? new Date(`${iso}T${hhmm}`);
}

/** First instant of a picked day on the store's clock. */
export function storeStartOfDay(day: Date): Date {
  return fromStoreWall(day, '00:00');
}

/** A `datetime-local` value (`YYYY-MM-DDTHH:mm`, no zone) read on the store's clock. */
export function fromStoreInput(raw: string): Date {
  // Only a value WITHOUT a zone is wall time; an instant with `Z` or an offset already says when it is.
  const wall = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw);
  return (wall && zonedLocalToUtc(wall[1], wall[2], zone)) || new Date(raw);
}

/** The store's offset from UTC at an instant, in minutes east of UTC (the `tzOffset` analytics parameter). */
export function storeTzOffset(instant = new Date()): number {
  const wall = `${zonedIsoDay(instant, zone)}T${zonedClock(instant, zone)}:00Z`;
  return Math.round((Date.parse(wall) - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/** The `datetime-local` value that shows an instant on the store's clock: the inverse of `fromStoreInput` (#1570). */
export function toStoreInput(instant: Date): string {
  return `${zonedIsoDay(instant, zone)}T${zonedClock(instant, zone)}`;
}

/** `YYYY-MM-DD` of an instant on the store's calendar. */
export function storeIsoDay(instant: Date): string {
  return zonedIsoDay(instant, zone);
}

/** `localDayRange` (the shared report-range contract) with the days counted on the store's calendar. */
export function storeDayRange(fromDay?: string, toDay?: string): ReportRange | undefined {
  const range = localDayRange(fromDay, toDay);
  return (
    range && {
      startDate: (fromDay && zonedDayStart(fromDay, zone)) || range.startDate,
      endDate: (toDay && zonedDayEnd(toDay, zone)) || range.endDate,
    }
  );
}

/** Last instant of a picked day on the store's clock. */
export function storeEndOfDay(day: Date): Date {
  return new Date(fromStoreWall(day, '23:59').getTime() + 59_999);
}
