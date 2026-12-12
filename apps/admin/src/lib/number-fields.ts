/**
 * Price, cost, discount and stock fields of the product forms: the text stays as typed (`type="text"`) and is read by the
 * ONE shared reader (`@ebda/shared` number-input). NaN = empty or unreadable; `numberFieldProblem` tells an unreadable
 * field from an empty one, so a typed "1,50" or "abc" is refused with the field's text instead of clearing the value.
 */
import { readMinor, readSigned, readWhole } from '@ebda/shared';

/** A money field in major units (EGP) as a number; NaN when empty or unreadable. Exact: made from piastres. */
export function majorNumber(raw: string): number {
  const r = readMinor(raw);
  return r.kind === 'ok' ? r.value / 100 : Number.NaN;
}

/** A percentage field (up to 2 decimals); NaN when empty or unreadable. */
export function percentNumber(raw: string): number {
  const r = readSigned(raw, 2);
  return r.kind === 'ok' ? r.value : Number.NaN;
}

/** A stock field as a whole number; empty = 0 as before; NaN when unreadable. */
export function stockNumberField(raw: string): number {
  const r = readWhole(raw);
  return r.kind === 'ok' ? r.value : r.kind === 'empty' ? 0 : Number.NaN;
}

/** True when the field holds text that is NOT a number (an empty field is not a problem). */
export function numberFieldProblem(raw: string, kind: 'money' | 'percent' | 'whole'): boolean {
  if (raw.trim() === '') return false;
  if (kind === 'percent') {
    // a percentage discount is 0 to 100
    const p = readSigned(raw, 2);
    return p.kind !== 'ok' || p.value < 0 || p.value > 100;
  }
  const r = kind === 'money' ? readMinor(raw) : readWhole(raw);
  return r.kind !== 'ok';
}
