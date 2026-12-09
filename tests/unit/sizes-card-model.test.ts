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
  it('same price for all: a new product price goes to every size that has another price', () => {
    const m = buildSizesModel(data([10000, 12000, null]));
    const p = buildVariantPatches(m.rows, {
      sameForAll: true,
      productPriceMinor: 11000,
      goldPriced: false,
    });
    expect(p.map(x => [x.variantId, x.body.price])).toEqual([
      ['a', 11000],
      ['b', 11000],
      ['c', 11000],
    ]);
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
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: false })).toEqual({
      kind: 'price',
      label: 'M',
    });
    m.rows[1].priceMajor = '120';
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
    expect(validateSizes(m.rows, { sameForAll: true, goldPriced: false })).toBeNull();
    expect(validateSizes(m.rows, { sameForAll: false, goldPriced: true })).toBeNull();
  });
});
