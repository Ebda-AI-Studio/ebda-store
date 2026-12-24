/**
 * ONE reader for a number typed into a price or stock field (a `type="number"` field hands back '' for text it cannot read,
 * so "1,500" or Arabic digits looked like an EMPTIED field and a price was silently cleared). The fields keep what was typed
 * (`type="text"`, see `DECIMAL_INPUT` / `WHOLE_INPUT`) and are read here:
 *  - Arabic-Indic and Persian digits become Western digits; the Arabic decimal sign (U+066B) is the point;
 *  - a thousands separator (comma or U+066C) is accepted only in the right place ("1,500", "1,500,000"), never "1,50";
 *  - letters, two points, a minus where it is not allowed and more decimals than allowed are INVALID;
 *  - only a truly empty field is empty.
 * Piasters are made from the digits, never through a float.
 */
import { toAsciiDigits } from './ascii-digits';

// pq-allow(unused-export): the return type of the exported readers; declaration emit needs it exported
export type NumberRead<T> = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'ok'; value: T };

/** Props for a size / price / stock field: the text stays as typed. */
export const DECIMAL_INPUT = { type: 'text', inputMode: 'decimal' } as const;
export const WHOLE_INPUT = { type: 'text', inputMode: 'numeric' } as const;

const GROUPED = /^\d{1,3}(?:,\d{3})+$/;

function split(raw: string, negative: boolean): { neg: boolean; int: string; frac: string } | null {
  const s = toAsciiDigits(raw).replace(/٫/g, '.').replace(/٬/g, ',').trim();
  const m = /^(-?)([\d,]*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const [, sign, intRaw, frac = ''] = m;
  if (sign && !negative) return null;
  if (intRaw.includes(',') && !GROUPED.test(intRaw)) return null;
  const int = intRaw.replace(/,/g, '');
  if (!int && !frac) return null;
  if (s.endsWith('.') && !frac) return null;
  return { neg: sign === '-', int: int || '0', frac };
}

/** A whole number (stock). `negative` allows a leading minus (a backorder shown as it is). */
export function readWhole(raw: string, opts: { negative?: boolean } = {}): NumberRead<number> {
  if (raw.trim() === '') return { kind: 'empty' };
  const p = split(raw, !!opts.negative);
  if (!p || p.frac !== '') return { kind: 'invalid' };
  const n = Number(p.int);
  if (!Number.isSafeInteger(n)) return { kind: 'invalid' };
  return { kind: 'ok', value: p.neg ? -n : n };
}

/** A price in major units (up to 2 decimals) as integer minor units; never negative, no float rounding. */
export function readMinor(raw: string): NumberRead<number> {
  if (raw.trim() === '') return { kind: 'empty' };
  const p = split(raw, false);
  if (!p || p.frac.length > 2) return { kind: 'invalid' };
  const minor = Number(p.int) * 100 + Number(p.frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) return { kind: 'invalid' };
  return { kind: 'ok', value: minor };
}

/**
 * REFUND-FIXES-1222 (1): what the refund amount box of the admin and staff apps holds, against all that is left (`cap`, minor units).
 * `text` null = not touched, which keeps the window's ordinary whole refund.
 */
export function readRefundAmount(text: string | null, cap: number) {
  if (text === null) return { minor: cap, lowered: false, invalid: false };
  const read = readMinor(text);
  const minor = read.kind === 'ok' ? read.value : 0;
  return { minor, lowered: minor !== cap, invalid: minor < 1 || minor > cap };
}

/** A signed decimal such as a percentage ("-10", "2.5"), up to `decimals` decimals; a float is fine here (not money). */
export function readSigned(raw: string, decimals = 1): NumberRead<number> {
  if (raw.trim() === '') return { kind: 'empty' };
  const p = split(raw, true);
  if (!p || p.frac.length > decimals) return { kind: 'invalid' };
  const n = Number(`${p.int}${p.frac ? `.${p.frac}` : ''}`);
  return Number.isFinite(n) ? { kind: 'ok', value: p.neg ? -n : n } : { kind: 'invalid' };
}
