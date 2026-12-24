import {
  intlLocale,
  formatPrice as sharedFormatPrice,
  minorToDecimalString,
  signedText,
  tryToMinor,
  REGION,
} from '@ebda/shared';
import { defaultLocale } from '../i18n/config';
import { storeTimeZone } from './store-time';

/**
 * The admin UI language, read where the UI declares it (`<html lang>`). Money, dates and counts follow it (audit G-5:
 * an Arabic admin showed "Oct 10, 2026" and "EGP 0.00"). Server render has no document: it falls back to the default
 * locale, and every caller of these helpers renders client-fetched data after mount.
 */
function uiLocale(): 'ar' | 'en' {
  if (typeof document !== 'undefined') {
    const lang = document.documentElement.lang;
    if (lang === 'en' || lang === 'ar') return lang;
  }
  return defaultLocale;
}

/** The currency as the UI language writes it («ج.م» / "EGP"); a code we hold no symbol for stays as it is. */
export function currencyLabel(code: string): string {
  return code === REGION.currency ? REGION.currencySymbol[uiLocale()] : code;
}

/** A catalogue name in the UI language: the Arabic one in Arabic when there is one. */
export function localName(name: string, nameAr: string | null | undefined): string {
  return uiLocale() === 'ar' && nameAr ? nameAr : name;
}

/**
 * The Intl locale tag for the CURRENT UI language: use it instead of a hard-coded 'en-US' / 'en-GB' in
 * `toLocaleDateString(...)` so an Arabic admin never shows English month names (audit G-5). Arabic comes from the shared
 * `intlLocale` (Western digits pinned, Rulings NUMERALS-1 / DIGITS-1); `en` keeps its regional tag (day-first en-GB)
 * when the caller asks for it, and English always renders Western digits.
 */
export function intlLocaleForUi(english: 'en-US' | 'en-GB' = 'en-US'): string {
  return uiLocale() === 'ar' ? intlLocale('ar') : english;
}

/** "4 hours ago" / «قبل 4 ساعات»: the age of a moment in the UI language (Latin digits, like every admin number). */
export function relativeAgo(iso: string): string {
  const rtf = new Intl.RelativeTimeFormat(`${uiLocale() === 'ar' ? 'ar' : 'en'}-u-nu-latn`, {
    numeric: 'always',
  });
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return rtf.format(-s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return rtf.format(-m, 'minute');
  const h = Math.round(m / 60);
  if (h < 24) return rtf.format(-h, 'hour');
  return rtf.format(-Math.round(h / 24), 'day');
}

/**
 * The admin renders Latin digits in both locales (issue 1971, Ruling
 * NUMERALS-1) — the same policy as its ICU messages (`i18n/formats.ts`). An
 * Arabic-locale price keeps its Arabic currency symbol (`1,500.00 ج.م`) but
 * not Arabic-Indic digits. House style (QA 2026-11-17 O1/N3, one formatter everywhere): thousands grouped, the currency
 * symbol in the UI language (`4,850 ج.م` / `EGP 4,850`), a whole-pound amount WITHOUT `.00` (same as the order pages and
 * the storefront) while a real fraction keeps its piastres (`450.50`). The locale defaults to the UI language; a caller
 * may still pass one. Pass `fixedDecimals: true` only for a ledger/invoice column that must align.
 */
export function formatPrice(
  amount: number,
  options?: Parameters<typeof sharedFormatPrice>[1]
): string {
  return sharedFormatPrice(amount, {
    locale: uiLocale(),
    ...options,
    numerals: 'latn',
  });
}

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/;

export function formatDate(date: string | null | undefined): string {
  if (!date) return '—';
  return new Date(date).toLocaleDateString(intlLocaleForUi(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    // A calendar date (no time, or stored as UTC midnight) must not move a day west of UTC.
    timeZone: CALENDAR_DATE.test(date) ? 'UTC' : storeTimeZone(),
  });
}

/** Date + time display (12-hour clock), in the UI language. */
export function formatDateTime(date: string | null | undefined): string {
  if (!date) return '—';
  return new Date(date).toLocaleString(intlLocaleForUi(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    // The store's clock, not the browser's: the printed receipt uses it too (register 3812).
    timeZone: storeTimeZone(),
  });
}

/** Converts a piastres integer to a bare "15.00" EGP string (2 decimal places).
 *  Use for table cells where the column header already states the currency,
 *  or for <input value> fields that need a plain decimal. */
export function minorToMajor(piastres: number): string {
  return minorToDecimalString(piastres);
}

/**
 * A change in percent with its sign ("+8.0%", "-3.2%"), isolated left to right: in an Arabic line the bare text reads "%8.0+".
 */
export function formatSignedPercent(percent: number, digits = 1): string {
  // the shared SIGN-1 helper isolates the sign and the number (the guard bans a hand-built "+")
  if (percent > 0) return signedText('+', `${percent.toFixed(digits)}%`);
  return `⁦${percent.toFixed(digits)}%⁩`;
}

export function formatNumber(num: number): string {
  return new Intl.NumberFormat(intlLocaleForUi()).format(num);
}

/**
 * Parses a merchant-typed EGP amount ("12", "12.5", "0.25") into integer piastres
 * WITHOUT floating-point math — `parseFloat('0.29') * 100` is 28.999…, and
 * a money input must never round a piastre away. Accepts Arabic-Indic digits and
 * the Arabic decimal separator, since the admin is used in Arabic. Returns
 * null for anything that is not a non-negative amount with at most
 * `REGION.currencyDecimals` (2) decimals — `'1.999'` is rejected, never rounded.
 */
export function majorToMinor(input: string): number | null {
  const normalized = input.trim().replace(/[٫,]/g, '.');
  if (!/^[\d٠-٩۰-۹]{1,9}(?:\.[\d٠-٩۰-۹]*)?$/.test(normalized)) return null;
  return tryToMinor(normalized);
}
