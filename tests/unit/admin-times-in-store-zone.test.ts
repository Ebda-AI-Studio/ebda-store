/**
 * Register 3812: screens, day filters and scheduling use the STORE's clock (Cairo when none is set), as the printed receipt
 * does, whatever the browser's time zone is.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate, formatDateTime } from '../../apps/admin/src/lib/format';
import { formatDateTime as orderPage } from '../../apps/admin/src/app/stores/[id]/orders/[orderId]/_components/format';
import { formatFiscalDate, periodRange } from '../../apps/admin/src/lib/fiscal-documents';
import { dateFieldValue, dateTimeLocalValue } from '../../apps/admin/src/lib/form-text';
import {
  setStoreTimeZone,
  storeDayRange,
  storeEndOfDay,
  storeStartOfDay,
  storeTzOffset,
} from '../../apps/admin/src/lib/store-time';
import { resolveDateRange } from '../../apps/admin/src/app/stores/[id]/analytics/_components/types';
import { formatDateTime as ordersApp } from '../../apps/orders/src/lib/format';
import {
  setStoreTimeZone as setOrdersZone,
  storeDay,
  storeDayBounds,
} from '../../apps/orders/src/lib/store-time';

/** 22:30 UTC on 21 December is 00:30 on 22 December in Cairo. */
const AT = '2026-12-21T22:30:00Z';
const savedTz = process.env.TZ;

afterEach(() => {
  setStoreTimeZone(null);
  setOrdersZone(null);
  vi.useRealTimers();
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

// +03 and -05: one ahead of Cairo, one a calendar day behind it at this instant.
describe.each(['Asia/Riyadh', 'America/New_York'])('browser in %s', browser => {
  beforeEach(() => {
    process.env.TZ = browser;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(AT));
  });

  it('shows Cairo time on lists, the order page, tax documents and the orders app', () => {
    expect(new Date(AT).getTimezoneOffset()).not.toBe(0); // the browser zone really switched
    expect(formatDate(AT)).toContain('22');
    expect(formatDateTime(AT)).toMatch(/\b12:30/);
    expect(orderPage(AT, 'en-US')).toMatch(/Dec 22.*\b12:30/);
    expect(formatFiscalDate(AT, 'en')).toMatch(/22 Dec.*00:30/);
    expect(ordersApp(AT, 'en-US')).toMatch(/Dec 22.*\b12:30/);
    expect(storeTzOffset()).toBe(120);
  });

  it('a calendar date does not move a day', () => {
    expect(formatDate('2026-12-22')).toContain('22');
    expect(formatDate('2026-12-22T00:00:00.000Z')).toContain('22');
  });

  it('an instant with its own zone is not re-read on the store clock', () => {
    expect(dateFieldValue('2026-12-22T09:00:00Z', 'create')).toBe('2026-12-22T09:00:00.000Z');
  });

  it('"today" is the day the times show', () => {
    const today = resolveDateRange('today');
    expect(today.startDate.toISOString()).toBe('2026-12-21T22:00:00.000Z');
    expect(today.endDate.toISOString()).toBe('2026-12-22T21:59:59.999Z');
    expect(storeDayRange('2026-12-22', '2026-12-22')).toEqual(today);
    expect(periodRange('thisMonth').from).toBe('2026-11-30T22:00:00.000Z');
    expect(storeDay()).toBe('2026-12-22');
    expect(storeDay(6)).toBe('2026-12-16');
    expect(storeDayBounds(storeDay(), storeDay())).toEqual(today);
  });

  it('a picked hour is the hour confirmed and the hour saved', () => {
    const saved = dateFieldValue('2026-12-22T09:00', 'create') as string;
    expect(saved).toBe('2026-12-22T07:00:00.000Z');
    expect(formatDateTime(saved)).toMatch(/9:00/);
    expect(dateTimeLocalValue(saved)).toBe('2026-12-22T09:00');
  });

  it('a store outside Cairo gets its own clock', () => {
    setStoreTimeZone('Asia/Dubai'); // +04
    setOrdersZone('Asia/Dubai');
    expect(formatDateTime(AT)).toMatch(/\b0?2:30/);
    expect(orderPage(AT, 'en-US')).toMatch(/Dec 22.*\b2:30/);
    expect(ordersApp(AT, 'en-US')).toMatch(/Dec 22.*\b0?2:30/);
    expect(storeTzOffset()).toBe(240);
    expect(resolveDateRange('today').startDate.toISOString()).toBe('2026-12-21T20:00:00.000Z');
    expect(dateFieldValue('2026-12-22T09:00', 'create')).toBe('2026-12-22T05:00:00.000Z');
  });

  it('a half-typed year in the range picker gives a date, not a RangeError', () => {
    expect(() => storeStartOfDay(new Date(202, 0, 1)).toISOString()).not.toThrow();
    expect(() => storeEndOfDay(new Date(202, 0, 1)).toISOString()).not.toThrow();
  });

  it('an invalid stored zone means Cairo', () => {
    setStoreTimeZone('Mars/Olympus');
    expect(formatDateTime(AT)).toMatch(/\b12:30/);
  });
});

/** Guard: a date formatted without a `timeZone` shows the browser's clock. Use `@/lib/store-time` (orders: `lib/store-time`). */
it('no admin or orders screen formats a date without naming a time zone', () => {
  const call =
    /\.toLocaleDateString\(|\.toLocaleTimeString\(|Intl\.DateTimeFormat\(|(?:new Date\([^()]*(?:\([^()]*\))?[^()]*\)|\b[dD]ate\w*|\b[dD]t?)\s*\.toLocaleString\(/g;
  // Cutting the ISO string to the minute prints UTC. Only a screen that says "UTC" beside the time may do it.
  const cut = /\.slice\(0, 16\)\.replace\('T'/g;
  const saysUtc = ['LegalAcceptancesPanel.tsx', 'policy-updates/page.tsx'];
  const root = join(__dirname, '../..');
  const bare: string[] = [];
  for (const app of ['apps/admin/src', 'apps/orders/src']) {
    for (const entry of readdirSync(join(root, app), { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (!/\.tsx?$/.test(entry.name) || /\.test\.|__tests__/.test(path)) continue;
      const src = readFileSync(path, 'utf8');
      if (!saysUtc.some(f => path.endsWith(f)))
        for (const m of src.matchAll(cut))
          bare.push(`${relative(root, path)}:${src.slice(0, m.index).split('\n').length}`);
      for (const m of src.matchAll(call)) {
        let end = m.index + m[0].length;
        for (let depth = 1; depth > 0 && end < src.length; end++)
          depth += src[end] === '(' ? 1 : src[end] === ')' ? -1 : 0;
        if (!src.slice(m.index, end).includes('timeZone'))
          bare.push(`${relative(root, path)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  expect(bare).toEqual([]);
});
