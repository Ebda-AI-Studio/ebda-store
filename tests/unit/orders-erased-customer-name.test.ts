/**
 * The picking app never shows the words an erasure writes into a name (register row 3990).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatAddressLines,
  isErasedAddress,
  personName,
  shownEmail,
} from '../../apps/orders/src/lib/format';

const SRC = join(__dirname, '../../apps/orders/src');

describe('the name of an erased customer in the orders app', () => {
  it('is said in the language of the screen', () => {
    for (const [first, last] of [
      ['Deleted', 'User'],
      ['Erased', 'User'],
    ]) {
      expect(personName(first, last, 'ar')).toBe('عميل محذوف');
      expect(personName(first, last, 'en')).toBe('Deleted customer');
    }
  });

  it('other names are shown as they are', () => {
    expect(personName('منى', 'أحمد', 'en')).toBe('منى أحمد');
    expect(personName('Mona', null, 'ar')).toBe('Mona');
    expect(personName(undefined, undefined, 'ar')).toBe('');
  });

  it('an erased order, left with only the marker, is read as a sentence and never as a raw key', () => {
    const erased = { anonymized: true } as never;
    const labels = {} as never;
    expect(isErasedAddress(erased)).toBe(true);
    expect(formatAddressLines(erased, labels, 'ar')).toEqual([
      'بيانات العميل اتمسحت بناءً على طلبه.',
    ]);
    expect(formatAddressLines(erased, labels, 'en')).toEqual([
      "This customer's data was erased at their request.",
    ]);
  });

  it('the address an erasure leaves on an account is not shown', () => {
    expect(shownEmail('erased-abc@anonymized.local')).toBe('');
    expect(shownEmail('mona@example.com')).toBe('mona@example.com');
    expect(shownEmail(undefined)).toBe('');
  });

  it('no screen joins a name by hand', () => {
    const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
      f =>
        /\.tsx$/.test(f) &&
        /\$\{[^}]*firstName|\[[^\]]*firstName[^\]]*\]/.test(readFileSync(join(SRC, f), 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});
