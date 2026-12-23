import { describe, it, expect } from 'vitest';
import {
  groupOrderLinesForDisplay,
  orderLineVariantTitle,
  localizeVariantTitle,
  variantTitleSegments,
  type OrderLineBase,
} from '@ebda/shared';

interface Line extends OrderLineBase {
  productName: string;
}

const dates: Line = {
  id: 'oi-1',
  productName: 'Dates',
  quantity: 1,
  price: 3724,
  bundleGroupId: 'group-1',
  bundleName: 'Ramadan Box',
  bundleNameAr: 'صندوق رمضان',
};
const honey: Line = {
  id: 'oi-2',
  productName: 'Sidr Honey',
  quantity: 1,
  price: 4966,
  bundleGroupId: 'group-1',
  bundleName: 'Ramadan Box',
  bundleNameAr: 'صندوق رمضان',
};
const nuts: Line = {
  id: 'oi-3',
  productName: 'Mixed Nuts',
  quantity: 2,
  price: 1655,
  bundleGroupId: 'group-1',
  bundleName: 'Ramadan Box',
  bundleNameAr: 'صندوق رمضان',
};
const soap: Line = {
  id: 'oi-4',
  productName: 'Soap',
  quantity: 1,
  price: 2000,
};

describe('groupOrderLinesForDisplay', () => {
  it('collapses every line sharing a bundleGroupId into ONE row', () => {
    const rows = groupOrderLinesForDisplay([dates, honey, nuts]);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('bundle');
  });

  it('sums the group to the bundle price, never a per-component share', () => {
    const rows = groupOrderLinesForDisplay([dates, honey, nuts]);
    const bundle = rows[0];
    if (bundle.kind !== 'bundle') throw new Error('expected a bundle row');
    // 3724 + 4966 + (1655*2) = 12000 — the allocation invariant's sum.
    expect(bundle.total).toBe(12000);
    expect(bundle.quantity).toBe(1);
  });

  it('never renders the per-component allocated prices as separate rows', () => {
    const rows = groupOrderLinesForDisplay([dates, honey, nuts]);
    // Only the collapsed bundle row exists — no 'item' rows for the box's
    // own components, so nothing exposes 3724 / 4966 / 3310 individually.
    expect(rows.every(r => r.kind === 'bundle')).toBe(true);
  });

  it('renders the SNAPSHOTTED bundle name, never a re-fetched one', () => {
    // Even if "the live bundle" has since been renamed, the helper only
    // ever reads bundleName off the line itself — it has no bundle-fetching
    // capability at all, so a renamed/deleted bundle can't reach it.
    const rows = groupOrderLinesForDisplay([{ ...dates, bundleName: 'Ramadan Box' }]);
    const bundle = rows[0];
    if (bundle.kind !== 'bundle') throw new Error('expected a bundle row');
    expect(bundle.name).toBe('Ramadan Box');
    expect(bundle.nameAr).toBe('صندوق رمضان');
  });

  it('two boxes of the same bundle (two bundleGroupIds) render as TWO rows', () => {
    const box2Dates: Line = { ...dates, id: 'oi-5', bundleGroupId: 'group-2' };
    const box2Honey: Line = { ...honey, id: 'oi-6', bundleGroupId: 'group-2' };
    const rows = groupOrderLinesForDisplay([dates, honey, nuts, box2Dates, box2Honey]);
    expect(rows).toHaveLength(2);
    expect(rows.every(r => r.kind === 'bundle')).toBe(true);
  });

  it('passes non-bundle lines through unchanged', () => {
    const rows = groupOrderLinesForDisplay([soap]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'item', item: soap });
  });

  it('mixes bundle groups and loose items, preserving first-appearance order', () => {
    const rows = groupOrderLinesForDisplay([soap, dates, honey, nuts]);
    expect(rows.map(r => r.kind)).toEqual(['item', 'bundle']);
  });

  it('a box with no snapshotted name falls back bilingually (Bundle / باقة)', () => {
    const rows = groupOrderLinesForDisplay([{ ...dates, bundleName: null, bundleNameAr: null }]);
    const bundle = rows[0];
    if (bundle.kind !== 'bundle') throw new Error('expected a bundle row');
    expect(bundle.name).toBe('Bundle');
    expect(bundle.nameAr).toBe('باقة');
  });

  it('a box with only an Arabic name shows it in both languages', () => {
    const rows = groupOrderLinesForDisplay([{ ...dates, bundleName: '', bundleNameAr: 'صندوق' }]);
    const bundle = rows[0];
    if (bundle.kind !== 'bundle') throw new Error('expected a bundle row');
    expect(bundle.name).toBe('صندوق');
    expect(bundle.nameAr).toBe('صندوق');
  });
});

describe('orderLineVariantTitle (Ruling B0-41)', () => {
  const both = { variantName: 'Rose / M / 54', variantNameAr: 'وردي / M / 54 سم' };
  it('Arabic snapshot in Arabic, canonical in English', () => {
    expect(orderLineVariantTitle(both, true)).toBe('وردي / M / 54 سم');
    expect(orderLineVariantTitle(both, false)).toBe('Rose / M / 54');
  });
  it('falls back across languages, never blank; null when there is no variant', () => {
    expect(orderLineVariantTitle({ variantName: 'Rose / M', variantNameAr: null }, true)).toBe(
      'Rose / M'
    );
    expect(orderLineVariantTitle({ variantName: '', variantNameAr: 'وردي' }, false)).toBe('وردي');
    expect(orderLineVariantTitle({ variantName: null, variantNameAr: null }, true)).toBeNull();
  });
});

describe('localizeVariantTitle (3215: «Size 7» in the Arabic cart)', () => {
  // Found live: checkout, thank-you and the admin order showed «Small» where the mail and account page showed «صغير».
  it('a plain Small / Medium / Large with no Arabic title reads Arabic on every screen', () => {
    expect(localizeVariantTitle('Small', null, true)).toBe('صغير');
    expect(localizeVariantTitle(' medium ', '', true)).toBe('متوسط');
    expect(localizeVariantTitle('Gold / Large', null, true)).toBe('Gold / كبير');
    expect(orderLineVariantTitle({ variantName: 'Small' }, true)).toBe('صغير');
    expect(localizeVariantTitle('Small', null, false)).toBe('Small');
    expect(localizeVariantTitle('Large Gift Box', null, true)).toBe('Large Gift Box');
  });
  it('Arabic with no Arabic title: «Size 7» reads «مقاس 7», as the product page does', () => {
    expect(localizeVariantTitle('Size 7', null, true)).toBe('مقاس 7');
    expect(localizeVariantTitle('Gold / Size 7', undefined, true)).toBe('Gold / مقاس 7');
    expect(localizeVariantTitle('Size XL', '', true)).toBe('مقاس XL');
  });
  it('the Arabic title wins; English is never touched; «One size» stays', () => {
    expect(localizeVariantTitle('Size 7', 'مقاس ٧', true)).toBe('مقاس ٧');
    expect(localizeVariantTitle('Size 7', null, false)).toBe('Size 7');
    expect(localizeVariantTitle('One size', null, true)).toBe('One size');
    expect(localizeVariantTitle(null, null, true)).toBeNull();
  });
});

describe('variantTitleSegments (F8)', () => {
  it('splits a title into its option values, trimmed, no empties', () => {
    expect(variantTitleSegments('وردي / M / 54 سم')).toEqual(['وردي', 'M', '54 سم']);
    expect(variantTitleSegments(' Rose /  / M ')).toEqual(['Rose', 'M']);
    expect(variantTitleSegments('One Size')).toEqual(['One Size']);
  });
});
