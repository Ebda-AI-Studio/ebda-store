import { describe, expect, it } from 'vitest';
import { matchAreaPrice, placeKey } from '../commerce/area-rate';
import { EGYPT_GOVERNORATES } from '../data/egypt-areas';
import { ORIGINAL_AREAS } from './egypt-areas-original';

type AreaRateLike = Parameters<typeof matchAreaPrice>[0][number];

const egypt = (fee: (governorate: string, area: string) => number): AreaRateLike[] =>
  EGYPT_GOVERNORATES.flatMap(g =>
    g.areas.map(a => ({
      governorate: g.en,
      governorateAr: g.ar,
      area: a.en,
      areaAr: a.ar,
      deliveryFee: fee(g.en, a.en),
      freeShippingThreshold: null,
      isActive: true,
    }))
  );
/** The fee for what was typed, or null when no price may be used. */
const fee = (rates: AreaRateLike[], area: string, governorate = '') => {
  const hit = matchAreaPrice(rates, [], { area, governorate }, () => null);
  return hit && 'rate' in hit ? hit.rate.deliveryFee : null;
};
const govCode = (en: string) => EGYPT_GOVERNORATES.find(g => g.en === en)?.code ?? '';
const cairo50 = egypt(g => (g === 'Cairo' ? 5000 : 8000));

describe('placeKey', () => {
  it.each([
    ['المعادي', 'معادى'],
    ['مدينة نصر', ' مدينه  نصر '],
    ['إمبابة', 'امبابه'],
    ['بورفؤاد', 'بور فواد'],
    ['بئر العبد', 'بير العبد'],
    ['6 أكتوبر', '٦ اكتوبر'],
    ['El Gouna', 'al-gouna'],
    ['El Gouna', 'Gouna'],
    ['مَدينة نصر', 'مدينة نصر،'],
  ])('%s = %s', (a, b) => expect(placeKey(a)).toBe(placeKey(b)));

  it.each([
    ['القاهرة', 'القاهرة الجديدة'],
    ['Cairo', 'New Cairo'],
    ['شبرا', 'شبرا الخيمة'],
    ['دمياط', 'دمياط الجديدة'],
    ['Block 1-2', 'Block 12'],
    ['بلوك ١ - ٢', 'بلوك ١٢'],
  ])('%s is not %s', (a, b) => expect(placeKey(a)).not.toBe(placeKey(b)));

  it('gives every area of our list its own key, in both languages', () => {
    const owner = new Map<string, string>();
    for (const g of EGYPT_GOVERNORATES)
      for (const a of g.areas)
        for (const name of [a.en, a.ar]) {
          const place = `${g.en}|${a.en}`;
          expect(owner.get(placeKey(name)) ?? place, name).toBe(place);
          owner.set(placeKey(name), place);
        }
  });
});

describe('matchAreaPrice', () => {
  it('finds every area of the list by either name; without a governorate not the 14 that are also one', () => {
    let n = 0;
    const rates = egypt(() => ++n);
    const unclear = new Set<string>();
    for (const r of rates)
      for (const area of [r.area, r.areaAr!]) {
        for (const governorate of [r.governorate, r.governorateAr!])
          expect(fee(rates, area, governorate), `${area} / ${governorate}`).toBe(r.deliveryFee);
        const alsoGovernorate = r.area === r.governorate;
        if (alsoGovernorate) unclear.add(r.area);
        expect(fee(rates, area), area).toBe(alsoGovernorate ? null : r.deliveryFee);
      }
    expect(unclear.size).toBe(14); // + Giza (EGYPT-CITIES-1)
  });

  it('a zone does not step in for such a name when its capital has a price of its own', () => {
    const rates = egypt((_, a) => (a === 'Minya' ? 6000 : 9000));
    const zone = { id: 'z' };
    const of = (r: AreaRateLike[], governorate = '') =>
      matchAreaPrice(r, [zone], { area: 'المنيا', governorate }, () => zone);
    expect(of(rates)).toBeNull();
    expect(of(rates, 'المنيا')).toMatchObject({ rate: { area: 'Minya', deliveryFee: 6000 } });
    // no price for the capital itself: the zone, as for every other governorate name
    expect(of(rates.filter(r => r.area !== 'Minya'))).toEqual({ zone });
  });

  it('knows the usual short names', () => {
    const rates = egypt((_, a) => (/October|Ramadan|Shorouk|Obour/.test(a) ? 3000 : 8000));
    for (const name of [
      '٦ أكتوبر',
      'السادس من اكتوبر',
      '6th of October',
      '10 رمضان',
      'الشروق',
      'العبور',
    ])
      expect(fee(rates, name), name).toBe(3000);
  });

  it('takes a governorate typed as the area only when all of it has one price', () => {
    expect([fee(cairo50, 'القاهرة'), fee(cairo50, 'Cairo'), fee(cairo50, 'قاهره')]).toEqual([
      5000, 5000, 5000,
    ]);
    const split = egypt((_, a) => (a === 'Maadi' ? 4000 : 8000));
    expect(fee(split, 'القاهرة')).toBeNull();
    expect(fee(split, 'الجيزة')).toBe(8000);
  });

  it('uses the one price for an unknown name, also a free one, and none when prices differ', () => {
    expect(
      fee(
        egypt(() => 6000),
        'كفر غير معروف'
      )
    ).toBe(6000);
    expect(
      fee(
        egypt(() => 0),
        'كفر غير معروف'
      )
    ).toBe(0);
    expect(fee(cairo50, 'كفر غير معروف')).toBeNull();
    expect(
      fee(
        egypt(() => 6000),
        'كفر غير معروف',
        'Riyadh'
      )
    ).toBeNull();
    expect(
      fee(
        egypt(() => 6000),
        ' ، '
      )
    ).toBeNull();
  });

  it('EGYPT-CITIES-1: a store priced before the list grew still prices a new area at its one price, and never invents one', () => {
    const before = (f: (governorate: string, area: string) => number) =>
      egypt(f).filter(r => (ORIGINAL_AREAS[govCode(r.governorate)] ?? []).includes(r.area));
    const oldOnePrice = before(() => 6500);
    expect(oldOnePrice.length).toBe(Object.values(ORIGINAL_AREAS).flat().length);
    expect(fee(oldOnePrice, 'Gleem', 'Alexandria')).toBe(6500);
    expect(fee(oldOnePrice, 'جليم')).toBe(6500);
    // the owner priced governorates differently: a new area has no price of its own, so none is made up
    expect(
      fee(
        before(g => (g === 'Cairo' ? 5000 : 8000)),
        'Gleem',
        'Alexandria'
      )
    ).toBeNull();
    // an area the owner closed still blocks the one price
    const closedOld = before(() => 6500);
    closedOld[0]!.isActive = false;
    expect(fee(closedOld, 'Gleem', 'Alexandria')).toBeNull();
  });

  it('is not one price when a free-over amount differs, a zone exists, or only a part of Egypt is priced', () => {
    const over = egypt(() => 6000);
    over[0]!.freeShippingThreshold = 100_000;
    expect(fee(over, 'كفر غير معروف')).toBeNull();
    expect(
      fee(
        egypt(() => 6000).filter(r => r.governorate === 'Cairo'),
        'كفر غير معروف'
      )
    ).toBeNull();
    const address = { area: 'كفر غير معروف', governorate: '' };
    expect(
      matchAreaPrice(
        egypt(() => 6000),
        [{ id: 'z' }],
        address,
        () => null
      )
    ).toBeNull();
  });

  it('never prices an area the owner closed, whatever the others cost', () => {
    const closed = egypt(() => 6000).map(r => ({ ...r, isActive: r.area !== 'Maadi' }));
    for (const name of ['Maadi', 'المعادي', 'معادى', 'القاهرة', 'كفر غير معروف'])
      expect(fee(closed, name), name).toBeNull();
    expect(fee(closed, 'مدينة نصر')).toBe(6000);
    // an area of the owner's own, closed: it is in no list, only its row says so
    const own = { ...closed[0]!, area: 'Kafr X', areaAr: 'كفر س', isActive: false };
    expect(fee([...egypt(() => 6000), own], 'كفر س')).toBeNull();
  });

  it('does not choose between two places of one name with different prices', () => {
    const own = (governorate: string, deliveryFee: number): AreaRateLike => ({
      governorate,
      area: 'Ezbet Nasr',
      areaAr: 'عزبة نصر',
      deliveryFee,
      freeShippingThreshold: null,
      isActive: true,
    });
    const two = [own('Cairo', 3000), own('Giza', 7000)];
    expect([fee(two, 'عزبة نصر'), fee(two, 'Ezbet Nasr')]).toEqual([null, null]);
    expect([fee(two, 'عزبة نصر', 'الجيزة'), fee(two, 'Ezbet Nasr', 'Cairo')]).toEqual([7000, 3000]);
    expect(fee([own('Cairo', 3000), own('Giza', 3000)], 'عزبه نصر')).toBe(3000);
  });
});
