/**
 * Order of option values (sizes). The merchant's own order wins and is kept; plain known sizes that were never ordered by
 * hand show in their natural order; a new known size lands in its natural place without moving what the merchant set.
 */
import { describe, it, expect } from 'vitest';
import {
  OPTION_VALUE_HAND_BASE,
  sizeRank,
  isHandOrdered,
  orderOptionValues,
  positionsForNewValue,
  positionsForOrder,
} from '@ebda/shared';

const v = (value: string, position: number) => ({ value, position });
const names = (xs: Array<{ value: string }>) => xs.map(x => x.value);

describe('sizeRank', () => {
  it('knows letter sizes XXS to 5XL and their spellings', () => {
    const order = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];
    const ranks = order.map(x => sizeRank(x)!);
    expect(ranks.every(r => r !== null)).toBe(true);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(sizeRank('2XL')).toBe(sizeRank('XXL'));
    expect(sizeRank('Small')).toBe(sizeRank('s'));
    expect(sizeRank('X-Large')).toBe(sizeRank('XL'));
    expect(sizeRank('كبير')).toBe(sizeRank('L'));
  });
  it('knows numbers (shoe / EU sizes) and refuses colours and words', () => {
    expect(sizeRank('38')).toBeLessThan(sizeRank('40')!);
    expect(sizeRank('Red')).toBeNull();
    expect(sizeRank('2 liters')).toBeNull();
  });
});

describe('orderOptionValues', () => {
  it('shows plain known sizes in natural order when never ordered by hand', () => {
    const got = orderOptionValues([v('M', 0), v('L', 1), v('S', 2)]);
    expect(names(got)).toEqual(['S', 'M', 'L']);
  });
  it('keeps the stored order for colours and mixed values', () => {
    expect(names(orderOptionValues([v('Red', 0), v('Blue', 1), v('Green', 2)]))).toEqual([
      'Red',
      'Blue',
      'Green',
    ]);
    expect(names(orderOptionValues([v('M', 0), v('38', 1), v('S', 2)]))).toEqual(['M', '38', 'S']);
  });
  it('keeps a hand order, even for sizes', () => {
    const b = OPTION_VALUE_HAND_BASE;
    expect(isHandOrdered([b, b + 1, b + 2])).toBe(true);
    expect(isHandOrdered([0, 1, 2])).toBe(false);
    const got = orderOptionValues([v('M', b), v('L', b + 1), v('S', b + 2)]);
    expect(names(got)).toEqual(['M', 'L', 'S']);
  });
  it('does not change the input', () => {
    const input = [v('M', 0), v('S', 1)];
    orderOptionValues(input);
    expect(names(input)).toEqual(['M', 'S']);
  });
});

describe('positionsForNewValue', () => {
  it('puts a new known size in its natural place and leaves a hand order alone', () => {
    const b = OPTION_VALUE_HAND_BASE;
    // hand order: L, M (merchant wanted it that way). XL goes after L? natural: before the first larger one, else the end.
    const existing = [v('L', b), v('M', b + 1)];
    const plan = positionsForNewValue(existing, 'S');
    // S is smaller than every existing size: natural place is first
    const after = orderOptionValues([
      ...existing.map(e => ({ ...e })),
      { value: 'S', position: 0 },
    ]);
    expect(after.length).toBe(3);
    const apply = (plan.existing ?? []).reduce(
      (acc, p) => acc.map(e => (e.value === p.value ? { ...e, position: p.position } : e)),
      existing
    );
    const merged = orderOptionValues([...apply, { value: 'S', position: plan.position }]);
    expect(names(merged)).toEqual(['S', 'L', 'M']);
  });
  it('appends a value that is not a known size, and a size to an option of colours', () => {
    expect(positionsForNewValue([v('Red', 0), v('Blue', 1)], 'Green').position).toBe(2);
    expect(positionsForNewValue([v('Red', 0)], 'M').position).toBe(1);
  });
  it('is just an append while the option is not hand ordered (display sorts it)', () => {
    const plan = positionsForNewValue([v('M', 0), v('L', 1)], 'S');
    expect(plan.existing ?? []).toEqual([]);
    expect(plan.position).toBe(2);
  });
});

describe('positionsForOrder', () => {
  it('stores a chosen order above the base so it is a hand order', () => {
    expect(positionsForOrder(['a', 'b', 'c'])).toEqual([
      { id: 'a', position: OPTION_VALUE_HAND_BASE },
      { id: 'b', position: OPTION_VALUE_HAND_BASE + 1 },
      { id: 'c', position: OPTION_VALUE_HAND_BASE + 2 },
    ]);
  });
});
