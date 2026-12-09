/**
 * The product page's "Sizes and options" card: what it shows from the variants answer, which price mode it is in, and exactly
 * what Save sends. Nothing here deletes or rebuilds a variant; a stock edit is a CHECKED change (expectedInventory).
 */
import { describe, it, expect } from 'vitest';
import {
  buildSizesModel,
  priceMode,
  buildVariantPatches,
  validateSizes,
  totalStock,
  mergeRows,
  shownPrice,
} from '../../apps/admin/src/app/stores/[id]/products/[productId]/edit/_components/sizes-card-model';

const opt = (id: string, name: string, values: Array<[string, string]>) => ({
  id,
  name,
  nameAr: null,
  position: 0,
  values: values.map(([vid, value], i) => ({ id: vid, value, valueAr: null, position: i })),
});
const variant = (
  id: string,
  title: string,
  valueId: string,
  price: number | null,
  inventory: number,
  isActive = true
) => ({
  id,
  title,
  titleAr: null,
  sku: null,
  barcode: null,
  price,
  compareAtPrice: null,
  costPrice: null,
  inventory,
  weight: null,
  imageUrl: null,
  isActive,
  optionValues: [
    {
      optionId: 'o1',
      optionName: 'Size',
      optionNameAr: null,
      valueId,
      value: title,
      valueAr: null,
    },
  ],
});
const data = (prices: Array<number | null>) => ({
  product: {
    id: 'p',
    name: 'Tee',
    nameAr: null,
    sku: null,
    price: 10000,
    hasVariants: true,
    inventory: 4,
  },
  options: [
    opt('o1', 'Size', [
      ['vS', 'S'],
      ['vM', 'M'],
      ['vL', 'L'],
    ]),
  ],
  variants: [
    variant('a', 'S', 'vS', prices[0], 30),
    variant('b', 'M', 'vM', prices[1], 30),
    variant('c', 'L', 'vL', prices[2], 20),
  ],
});

describe('buildSizesModel', () => {
  it('lists every variant with name, price and stock in major units', () => {
    const m = buildSizesModel(data([10000, 10000, 10000]));
    expect(m.rows.map(r => [r.label, r.priceMajor, r.stock])).toEqual([
      ['S', '100.00', '30'],
      ['M', '100.00', '30'],
      ['L', '100.00', '20'],
    ]);
  });
  it('a variant with no price of its own shows the product price', () => {
    expect(buildSizesModel(data([null, null, null])).rows.map(r => r.priceMajor)).toEqual([
      '100.00',
      '100.00',
      '100.00',
    ]);
  });
  it('the quantity of a product with sizes is the sum of the active sizes (disabled ones do not count)', () => {
    const d = data([10000, 10000, 10000]);
    expect(totalStock(buildSizesModel(d).rows)).toBe(80);
    d.variants[2].isActive = false;
    expect(totalStock(buildSizesModel(d).rows)).toBe(60);
  });
  it('has no card for a product without variants', () => {
    const d = data([1, 1, 1]);
    d.variants = [];
    expect(buildSizesModel(d).rows).toEqual([]);
  });
  it('gives one order list per option with two or more values', () => {
    expect(buildSizesModel(data([1, 1, 1])).orders[0].values.map(v => v.label)).toEqual([
      'S',
      'M',
      'L',
    ]);
  });
});

describe('priceMode', () => {
  it('is "same" when every size costs what the product costs', () => {
    const m = buildSizesModel(data([10000, null, 10000]));
    expect(priceMode(m.rows, 10000)).toEqual({ kind: 'same' });
  });
  it('is "different" with the range when sizes differ', () => {
    const m = buildSizesModel(data([10000, 12000, 15000]));
    expect(priceMode(m.rows, 10000)).toEqual({
      kind: 'different',
      minMinor: 10000,
      maxMinor: 15000,
    });
  });
});

describe('buildVariantPatches', () => {
  it('sends nothing when nothing changed', () => {
    const m = buildSizesModel(data([10000, 10000, 10000]));
    expect(
      buildVariantPatches(m.rows, { sameForAll: true, productPriceMinor: 10000, goldPriced: false })
    ).toEqual([]);
  });
  it('same price for all means the sizes FOLLOW the product: no fixed price is written, a size with its own price loses it', () => {
    // a and b have their own price, c has none (it follows the product)
    const m = buildSizesModel(data([10000, 12000, null]));
    const p = buildVariantPatches(m.rows, {
      sameForAll: true,
      productPriceMinor: 11000,
      goldPriced: false,
    });
    expect(p.map(x => [x.variantId, x.body.price])).toEqual([
      ['a', null],
      ['b', null],
    ]);
    // nothing anywhere is a fixed price
    expect(p.every(x => x.body.price === null)).toBe(true);
  });
  it('a size that follows the product and shows a different price is never given a price of its own by another edit', () => {
    const m = buildSizesModel(data([null, null, null]));
    m.rows[0].stock = '31';
    const p = buildVariantPatches(m.rows, {
      sameForAll: true,
      productPriceMinor: 12000,
      goldPriced: false,
    });
    expect(p).toEqual([{ variantId: 'a', body: { inventory: 31, expectedInventory: 30 } }]);
  });
  it('a new price of a size also clears its stale compare-at price', () => {
    const d = data([10000, 12000, 15000]);
    d.variants[1] = { ...d.variants[1], compareAtPrice: 14000 };
    const m = buildSizesModel(d);
    m.rows[1].priceMajor = '110';
    m.rows[1].priceTouched = true;
    const p = buildVariantPatches(m.rows, {
      sameForAll: false,
      productPriceMinor: 10000,
      goldPriced: false,
    });
    expect(p).toEqual([{ variantId: 'b', body: { price: 11000, compareAtPrice: null } }]);
  });
  it('a stock edit is a checked change: the number the merchant saw travels with the new one', () => {
    const m = buildSizesModel(data([10000, 10000, 10000]));
    m.rows[1].stock = '35';
    const p = buildVariantPatches(m.rows, {
      sameForAll: true,
      productPriceMinor: 10000,
      goldPriced: false,
    });
    expect(p).toEqual([{ variantId: 'b', body: { inventory: 35, expectedInventory: 30 } }]);
  });
  it('different prices: only the edited size is sent, in piastres', () => {
    const m = buildSizesModel(data([10000, 12000, 15000]));
    m.rows[2].priceMajor = '149.5';
    m.rows[2].priceTouched = true;
    const p = buildVariantPatches(m.rows, {
      sameForAll: false,
      productPriceMinor: 10000,
      goldPriced: false,
    });
    expect(p).toEqual([{ variantId: 'c', body: { price: 14950 } }]);
  });
  it('a gold-priced product never gets a price written, only stock', () => {
    const m = buildSizesModel(data([10000, 12000, 15000]));
    m.rows[0].priceMajor = '1';
    m.rows[0].priceTouched = true;
    m.rows[0].stock = '31';
    const p = buildVariantPatches(m.rows, {
      sameForAll: true,
      productPriceMinor: 99,
      goldPriced: true,
    });
    expect(p).toEqual([{ variantId: 'a', body: { inventory: 31, expectedInventory: 30 } }]);
  });
  it('never sends anything that deletes or rebuilds: only price, inventory and expectedInventory', () => {
    const m = buildSizesModel(data([10000, 10000, 10000]));
    m.rows.forEach(r => {
      r.priceMajor = '90';
      r.priceTouched = true;
      r.stock = '1';
    });
    const keys = new Set(
      buildVariantPatches(m.rows, {
        sameForAll: false,
        productPriceMinor: 10000,
        goldPriced: false,
      }).flatMap(p => Object.keys(p.body))
    );
    expect([...keys].sort()).toEqual(['expectedInventory', 'inventory', 'price']);
  });
});

describe('validateSizes', () => {
  it('refuses an empty or negative price and a stock that is not a whole number, naming the size', () => {
    const m = buildSizesModel(data([10000, 12000, 15000]));
    m.rows[1].priceMajor = '';
    m.rows[1].priceTouched = true;
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: false })).toEqual({
      kind: 'price',
      label: 'M',
    });
    m.rows[1].priceMajor = '120';
    m.rows[1].priceTouched = true;
    m.rows[2].stock = '-3';
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: false })).toEqual({
      kind: 'stock',
      label: 'L',
    });
    m.rows[2].stock = '3';
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: false })).toBeNull();
  });
  it('does not look at the size prices when the price is the same for all or gold', () => {
    const m = buildSizesModel(data([10000, 12000, 15000]));
    m.rows[1].priceMajor = '';
    m.rows[1].priceTouched = true;
    expect(validateSizes(m.rows, { sameForAll: true, goldPriced: false })).toBeNull();
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: true })).toBeNull();
  });
});

describe('mergeRows: a refetch never replaces what the merchant typed', () => {
  const fresh = (prices: Array<number | null>, stock: number[]) => {
    const d = data(prices);
    d.variants.forEach((v, i) => (v.inventory = stock[i]));
    return buildSizesModel(d).rows;
  };
  it('takes the server stock of an untouched size and keeps the typed stock of an edited one', () => {
    const before = fresh([10000, 10000, 10000], [30, 30, 20]);
    before[0].stock = '40'; // S edited, base 30
    const merged = mergeRows(before, fresh([10000, 10000, 10000], [30, 28, 20]));
    expect(merged[0].stock).toBe('40');
    expect(merged[0].loadedStock).toBe(30); // the number the merchant SAW stays the base
    expect(merged[1].stock).toBe('28'); // untouched: today's number
    expect(merged[1].loadedStock).toBe(28);
  });
  it('shows the live stock beside a typed one when it moved meanwhile', () => {
    const before = fresh([10000, 10000, 10000], [30, 30, 20]);
    before[0].stock = '40';
    const merged = mergeRows(before, fresh([10000, 10000, 10000], [22, 30, 20]));
    expect(merged[0]).toMatchObject({ stock: '40', loadedStock: 30, liveStock: 22 });
  });
  it('a size saved now takes everything from the server', () => {
    const before = fresh([10000, 10000, 10000], [30, 30, 20]);
    before[0].stock = '40';
    const merged = mergeRows(before, fresh([10000, 10000, 10000], [40, 30, 20]), {
      saved: new Set(['a']),
    });
    expect(merged[0]).toMatchObject({ stock: '40', loadedStock: 40, liveStock: null });
  });
  it('a size the server already holds at the typed stock (a lost answer) is simply saved', () => {
    const before = fresh([10000, 10000, 10000], [30, 30, 20]);
    before[0].stock = '40';
    const merged = mergeRows(before, fresh([10000, 10000, 10000], [40, 30, 20]));
    expect(merged[0]).toMatchObject({ stock: '40', loadedStock: 40, liveStock: null });
    expect(
      buildVariantPatches(merged, { sameForAll: true, productPriceMinor: 10000, goldPriced: false })
    ).toEqual([]);
  });
  it('keeps a typed price', () => {
    const before = fresh([10000, 12000, 15000], [30, 30, 20]);
    before[1].priceMajor = '99';
    before[1].priceTouched = true;
    const merged = mergeRows(before, fresh([10000, 12000, 15000], [30, 30, 20]));
    expect(merged[1].priceMajor).toBe('99');
  });
});

describe('N3 N4 n3: backorder stock, a following size follows the typed page price, retyping after a conflict', () => {
  it('N3: a seen stock below zero is kept as it is, and restocking from -3 to 10 is a checked change against -3', () => {
    const d = data([10000, 10000, 10000]);
    d.variants[0].inventory = -3;
    const m = buildSizesModel(d);
    expect(m.rows[0]).toMatchObject({ stock: '-3', loadedStock: -3 });
    // untouched: not a problem, not sent
    expect(validateSizes(m.rows, { sameForAll: true, goldPriced: false })).toBeNull();
    expect(
      buildVariantPatches(m.rows, { sameForAll: true, productPriceMinor: 10000, goldPriced: false })
    ).toEqual([]);
    m.rows[0].stock = '10';
    expect(
      buildVariantPatches(m.rows, { sameForAll: true, productPriceMinor: 10000, goldPriced: false })
    ).toEqual([{ variantId: 'a', body: { inventory: 10, expectedInventory: -3 } }]);
    // a TYPED negative number is still refused
    m.rows[0].stock = '-5';
    expect(validateSizes(m.rows, { sameForAll: true, goldPriced: false })).toEqual({
      kind: 'stock',
      label: 'S',
    });
  });

  it('N4: with the box off a size that follows the product shows the page price at once; own-price sizes show their own', () => {
    const m = buildSizesModel(data([null, 12000, null]));
    expect(shownPrice(m.rows[0], '110', false)).toBe('110');
    expect(shownPrice(m.rows[1], '110', false)).toBe('120.00');
    m.rows[0].priceMajor = '95';
    m.rows[0].priceTouched = true;
    expect(shownPrice(m.rows[0], '110', false)).toBe('95');
  });

  it('N4: a following size typed at the OLD product price is a real change once the product price moved', () => {
    const m = buildSizesModel(data([null, 12000, 15000]));
    m.rows[0].priceMajor = '100.00'; // what it showed before the product went to 110
    m.rows[0].priceTouched = true;
    const p = buildVariantPatches(m.rows, {
      sameForAll: false,
      productPriceMinor: 11000,
      goldPriced: false,
    });
    expect(p).toEqual([{ variantId: 'a', body: { price: 10000 } }]);
    // and an untouched following size is never fixed to a price
    const q = buildSizesModel(data([null, 12000, 15000]));
    expect(
      buildVariantPatches(q.rows, {
        sameForAll: false,
        productPriceMinor: 11000,
        goldPriced: false,
      })
    ).toEqual([]);
  });

  it('n3: after a conflict, typing the first number again is a change compared with the live stock; untouched it is not', () => {
    const m = buildSizesModel(data([10000, 10000, 10000]));
    const r = m.rows[0]; // saw 30
    r.stock = '30';
    r.liveStock = 22; // refused earlier: live is 22
    const opts = { sameForAll: true, productPriceMinor: 10000, goldPriced: false };
    expect(buildVariantPatches([r], opts)).toEqual([]); // not touched since: nothing is sent behind the merchant's back
    r.stockTouched = true;
    expect(buildVariantPatches([r], opts)).toEqual([
      { variantId: 'a', body: { inventory: 30, expectedInventory: 22 } },
    ]);
  });
});
