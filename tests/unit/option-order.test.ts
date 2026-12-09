/**
 * Order of option values (sizes). The merchant's own order wins and is kept; plain known sizes that were never ordered by
 * hand show in their natural order; a new known size lands in its natural place without moving what the merchant set.
 */
import { describe, it, expect } from 'vitest';
import {
  OPTION_VALUE_HAND_BASE,
  orderOptionValues,
  positionsForNewValue,
  positionsForOrder,
} from '@ebda/shared';

const v = (value: string, position: number) => ({ value, position });
const names = (xs: Array<{ value: string }>) => xs.map(x => x.value);

describe('which values count as plain sizes (seen through orderOptionValues)', () => {
  // Scrambled input; the natural order proves every value was recognised as a size on one line.
  const shown = (xs: string[]) => names(orderOptionValues(xs.map((x, i) => v(x, xs.length - i))));
  it('knows letter sizes XXS to 5XL', () => {
    const order = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];
    expect(shown([...order].reverse())).toEqual(order);
  });
  it('treats several spellings of one size as the same size', () => {
    expect(shown(['L', 'Small', 'XL', 'XXS'])).toEqual(['XXS', 'Small', 'L', 'XL']);
    expect(shown(['2XL', 'X-Large', 'S'])).toEqual(['S', 'X-Large', '2XL']);
    expect(names(orderOptionValues([v('كبير', 0), v('S', 1)]))).toEqual(['S', 'كبير']);
  });
  it('knows numbers (shoe / EU sizes) in numeric order', () => {
    expect(shown(['40', '38', '42'])).toEqual(['38', '40', '42']);
  });
  it('keeps the stored order when any value is a colour or a word', () => {
    expect(names(orderOptionValues([v('Red', 0), v('M', 1), v('S', 2)]))).toEqual([
      'Red',
      'M',
      'S',
    ]);
    expect(names(orderOptionValues([v('2 liters', 0), v('1 liter', 1)]))).toEqual([
      '2 liters',
      '1 liter',
    ]);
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
    // a position at or above the base marks a hand order; below it the natural order of plain sizes applies
    expect(names(orderOptionValues([v('M', 0), v('L', 1), v('S', 2)]))).toEqual(['S', 'M', 'L']);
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
