import {
  formatMoney,
  minorToDecimalString,
  resolveStoreTimeZone,
  withNumerals,
} from '@ebda/shared';
import {
  storeDayRange,
  storeEndOfDay,
  storeStartOfDay,
  storeTimeZone,
  storeWallDate,
} from './store-time';

/** Document kinds the fiscal-document API issues (rulings MONEYB-1, MONEYB-4). */
export const FISCAL_DOC_TYPES = [
  'tax_invoice',
  'receipt',
  'credit_note',
  'refund_receipt',
  'order_record',
  'billing_record',
] as const;

export type FiscalDocType = (typeof FISCAL_DOC_TYPES)[number];

export interface FiscalDocument {
  id: string;
  orderId: string | null;
  docType: FiscalDocType;
  number: string;
  status: 'issued' | 'cancelled';
  issuedAt: string;
  cancelledAt: string | null;
  originalNumber: string | null;
  /** Integer piastres. */
  netAmount: number;
  vatAmount: number;
  totalAmount: number;
  currency: string;
  orderNumber: string | null;
  /** Archive / list enrichment (optional: older API responses lack it). */
  customerName?: string | null;
  /** Masked phone/e-mail, never the full value. */
  contactMasked?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  etaStatus?: string | null;
  etaUuid?: string | null;
  /** Deleted-store archive only: false = the status could not be read from the archive (show "not recorded", never "not submitted"). */
  etaKnown?: boolean;
}

export interface ArchiveStoreSummary {
  documentCount: number;
  lastIssuedAt: string | null;
  lastNumber: string | null;
  period: { from: string; to: string; net: number; vat: number; gross: number; count: number };
  taxProfileStatus: string | null;
  trnPresent: boolean;
  etaConnected: boolean;
  etaEnabled: boolean;
  etaEnvironment: string | null;
}

export type ArchivePeriod = 'thisMonth' | 'lastMonth' | 'thisYear';

/** ISO bounds of a preset period in the store's calendar (Cairo on platform pages). */
export function periodRange(period: ArchivePeriod, now = new Date()): { from: string; to: string } {
  const today = storeWallDate(now);
  const y = today.getFullYear();
  const m = today.getMonth();
  const start = (year: number, month: number) =>
    storeStartOfDay(new Date(year, month, 1)).toISOString();
  if (period === 'lastMonth')
    return { from: start(y, m - 1), to: storeEndOfDay(new Date(y, m, 0)).toISOString() };
  if (period === 'thisYear') return { from: start(y, 0), to: now.toISOString() };
  return { from: start(y, m), to: now.toISOString() };
}

/** `YYYY-MM-DD` from a date input → ISO instant at the start / end of that day. */
export function dayBound(day: string, end: boolean): string | null {
  const range = storeDayRange(day, day);
  return range ? (end ? range.endDate : range.startDate).toISOString() : null;
}

export function formatFiscalMoney(minor: number, currency: string, locale: string): string {
  if (locale === 'ar') return formatMoney(minor, 'ar', { currency, fixedDecimals: true });
  return `${minorToDecimalString(minor, currency)} ${currency}`;
}

/** Issue date in the store's timezone (an Egyptian merchant's day, not the browser's). */
export function formatFiscalDate(iso: string, locale: string, timeZone?: string | null): string {
  return new Date(iso).toLocaleString(
    locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB',
    withNumerals({
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timeZone ? resolveStoreTimeZone(timeZone) : storeTimeZone(),
    })
  );
}
