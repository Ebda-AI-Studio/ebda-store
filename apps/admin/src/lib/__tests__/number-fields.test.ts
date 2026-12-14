import { describe, expect, it } from 'vitest';
import { majorNumber, numberFieldProblem, percentNumber, stockNumberField } from '../number-fields';
import { parentStockField } from '../product-payload';

describe('product form number fields', () => {
  it('reads "1,500" and "130.5"; an unreadable or empty text is NaN, never a quiet 0 or a different number', () => {
    expect(majorNumber('1,500')).toBe(1500);
    expect(majorNumber('130.5')).toBe(130.5);
    expect(majorNumber('1.15')).toBe(1.15);
    expect(majorNumber('abc')).toBeNaN();
    expect(majorNumber('1,50')).toBeNaN();
    expect(majorNumber('')).toBeNaN();
    expect(percentNumber('12.5')).toBe(12.5);
    expect(percentNumber('x')).toBeNaN();
    expect(stockNumberField('')).toBe(0);
    expect(stockNumberField('1,500')).toBe(1500);
    expect(stockNumberField('abc')).toBeNaN();
  });

  it('numberFieldProblem: only text that is not a number is a problem, an empty field is not', () => {
    expect(numberFieldProblem('', 'money')).toBe(false);
    expect(numberFieldProblem('  ', 'whole')).toBe(false);
    expect(numberFieldProblem('1,500', 'money')).toBe(false);
    expect(numberFieldProblem('abc', 'money')).toBe(true);
    expect(numberFieldProblem('1,50', 'money')).toBe(true);
    expect(numberFieldProblem('12.5', 'percent')).toBe(false);
    expect(numberFieldProblem('1.5', 'whole')).toBe(true);
  });

  it('parentStockField reads "1,500" and refuses unreadable text instead of writing 0', () => {
    expect(parentStockField(false, '1,500', 8)).toEqual({
      invalid: false,
      fields: { inventory: 1500, expectedInventory: 8 },
    });
    expect(parentStockField(false, 'abc', 8)).toEqual({ invalid: true });
    expect(parentStockField(false, '', 8)).toEqual({
      invalid: false,
      fields: { inventory: 0, expectedInventory: 8 },
    });
  });

  it('B5: a percentage discount outside 0-100 is refused; stock below 0 by typing is refused (a shown backorder stays)', () => {
    expect(numberFieldProblem('150', 'percent')).toBe(true);
    expect(numberFieldProblem('-5', 'percent')).toBe(true);
    expect(numberFieldProblem('100', 'percent')).toBe(false);
    expect(numberFieldProblem('0', 'percent')).toBe(false);
    expect(numberFieldProblem('-1', 'whole')).toBe(true);
    expect(parentStockField(false, '-5', 8)).toEqual({ invalid: true });
    expect(parentStockField(false, '-3', -3)).toEqual({ invalid: false, fields: {} });
  });
});
