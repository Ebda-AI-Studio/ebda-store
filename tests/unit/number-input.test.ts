/**
 * The ONE reader for a number typed into a price or stock field. A `type="number"` field handed back '' for text it could
 * not read, so "1,500" or Arabic digits looked like an emptied price and the size silently followed the product price.
 * Only a truly empty field is empty; Arabic digits and a right-placed thousands separator are read; the rest is invalid.
 * (Arabic digits are written as escapes here: the digits guard keeps source files Western.)
 */
import { describe, expect, it } from 'vitest';
import { readMinor, readSigned, readWhole } from '@ebda/shared';

const ar = (s: string) => s.replace(/\d/g, d => String.fromCharCode(0x0660 + Number(d)));
const fa = (s: string) => s.replace(/\d/g, d => String.fromCharCode(0x06f0 + Number(d)));
const ok = (value: number) => ({ kind: 'ok', value });
const EMPTY = { kind: 'empty' };
const BAD = { kind: 'invalid' };

describe('readMinor (a price in major units -> integer piastres)', () => {
  const table: Array<[string, unknown]> = [
    ['', EMPTY],
    ['   ', EMPTY],
    ['130', ok(13000)],
    ['130.5', ok(13050)],
    ['130.50', ok(13050)],
    ['0.01', ok(1)],
    ['.5', ok(50)],
    ['1,500', ok(150000)],
    ['1,500.25', ok(150025)],
    ['1,500,000', ok(150000000)],
    [ar('1,500'.replace(',', '٬')), ok(150000)],
    [ar('1500٫5'), ok(150050)],
    [fa('130'), ok(13000)],
    [' 130 ', ok(13000)],
    ['1.15', ok(115)], // no float rounding: 1.15 * 100 would be 114.99999999999999
    ['1.005'.slice(0, 4), ok(100)],
    ['1,50', BAD],
    ['1,5000', BAD],
    [',500', BAD],
    ['abc', BAD],
    ['12abc', BAD],
    ['1.2.3', BAD],
    ['1.234', BAD],
    ['-5', BAD],
    ['1.', BAD],
    ['1e3', BAD],
    ['1 500', BAD],
  ];
  it.each(table)('%j', (input, expected) => {
    expect(readMinor(input)).toEqual(expected);
  });
});

describe('readWhole (stock)', () => {
  it.each<[string, boolean, unknown]>([
    ['', false, EMPTY],
    ['12', false, ok(12)],
    ['1,500', false, ok(1500)],
    [ar('12'), false, ok(12)],
    [ar('1\u066C500'), false, ok(1500)],
    ['-3', true, ok(-3)],
    ['-3', false, BAD],
    ['1.5', false, BAD],
    ['1,50', false, BAD],
    ['abc', false, BAD],
    ['--3', true, BAD],
  ])('%j (negative allowed: %s)', (input, negative, expected) => {
    expect(readWhole(input, { negative })).toEqual(expected);
  });
});

describe('readSigned (a percentage)', () => {
  it.each<[string, unknown]>([
    ['', EMPTY],
    ['-10', ok(-10)],
    ['2.5', ok(2.5)],
    ['2.55', BAD],
    ['x', BAD],
  ])('%j', (input, expected) => {
    expect(readSigned(input, 1)).toEqual(expected);
  });
});
