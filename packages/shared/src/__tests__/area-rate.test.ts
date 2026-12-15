import { describe, expect, it } from 'vitest';
import { matchAreaPrice, placeKey, withInheritedAreaRates } from '../commerce/area-rate';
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
    // every area x both names x both governorate names: ~12 s on a laptop, 41 s on a loaded CI shard
    // (merge-queue run 49429187492, 2026-12-15), past vitest's 30 s default. Exhaustive on purpose.
  }, 120_000);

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
    // EGYPT-CITIES-PRICE-1: each governorate priced uniformly: a new area inherits ITS governorate's price
    const perGov = before(g => (g === 'Cairo' ? 5000 : 8000));
    expect(fee(perGov, 'Gleem', 'Alexandria')).toBe(8000);
    expect(fee(perGov, 'Abdeen', 'Cairo')).toBe(5000);
    expect(fee(perGov, 'عابدين')).toBe(5000);
    // mixed prices inside the governorate: the new area stays unpriced, and unpriced is never free
    const mixed = before((g, a) => (g === 'Alexandria' && a === 'Smouha' ? 9000 : 8000));
    expect(fee(mixed, 'Gleem', 'Alexandria')).toBeNull();
    expect(fee(mixed, 'Abdeen', 'Cairo')).toBe(8000);
    // an own row of the new area (here closed) is its answer, not an inheritance
    const closedNew = [
      ...before(() => 6500),
      {
        governorate: 'Alexandria',
        governorateAr: 'الإسكندرية',
        area: 'Gleem',
        areaAr: 'جليم',
        deliveryFee: 6500,
        freeShippingThreshold: null,
        isActive: false,
      },
    ];
    expect(fee(closedNew, 'Gleem', 'Alexandria')).toBeNull();
  });

  it('EGYPT-CITIES-PRICE-1: checkout is offered the new areas that inherit a price, and none that would be unpriced', () => {
    const before = (f: (governorate: string, area: string) => number) =>
      egypt(f).filter(r => (ORIGINAL_AREAS[govCode(r.governorate)] ?? []).includes(r.area));
    const offered = (rates: AreaRateLike[], area: string) =>
      withInheritedAreaRates(rates).find(r => r.area === area);
    const uniform = before(g => (g === 'Cairo' ? 5000 : 8000));
    expect(offered(uniform, 'Gleem')).toMatchObject({
      governorate: 'Alexandria',
      deliveryFee: 8000,
    });
    expect(offered(uniform, 'Abdeen')).toMatchObject({ governorate: 'Cairo', deliveryFee: 5000 });
    const mixed = before((g, a) => (g === 'Alexandria' && a === 'Smouha' ? 9000 : 8000));
    expect(offered(mixed, 'Gleem')).toBeUndefined();
    expect(offered(mixed, 'Abdeen')?.deliveryFee).toBe(8000);
    // nothing priced: nothing is offered, never a free area
    expect(withInheritedAreaRates([])).toEqual([]);
  });

  describe('EGYPT-CITIES-PRICE-1: a new area is opened only when the owner priced the WHOLE governorate before the list grew', () => {
    const originalsOf = (gov: string) =>
      egypt(() => 8000).filter(
        r => r.governorate === gov && (ORIGINAL_AREAS[govCode(gov)] ?? []).includes(r.area)
      );
    const row = (gov: string, area: string, over: Partial<AreaRateLike> = {}): AreaRateLike => {
      const g = EGYPT_GOVERNORATES.find(x => x.en === gov)!;
      const a = g.areas.find(x => x.en === area)!;
      return {
        governorate: g.en,
        governorateAr: g.ar,
        area: a.en,
        areaAr: a.ar,
        deliveryFee: 8000,
        freeShippingThreshold: null,
        isActive: true,
        ...over,
      };
    };

    it('one priced area of N does not open the governorate: a new area is unpriced at checkout and not offered', () => {
      const one = [row('Alexandria', 'Smouha')];
      expect(fee(one, 'Gleem', 'Alexandria')).toBeNull();
      expect(fee(one, 'جليم')).toBeNull();
      expect(withInheritedAreaRates(one).map(r => r.area)).toEqual(['Smouha']);
      // some, not all, of the original areas
      const some = originalsOf('Alexandria').slice(0, 4);
      expect(fee(some, 'Stanley', 'Alexandria')).toBeNull();
      expect(withInheritedAreaRates(some).some(r => 'inherited' in r)).toBe(false);
    });

    it('a closed original area, or one never priced, keeps the governorate shut', () => {
      const closed = originalsOf('Alexandria').map((r, i) =>
        i === 0 ? { ...r, isActive: false } : r
      );
      expect(fee(closed, 'Gleem', 'Alexandria')).toBeNull();
      expect(withInheritedAreaRates(closed).some(r => 'inherited' in r)).toBe(false);
      expect(fee(originalsOf('Alexandria').slice(1), 'Gleem', 'Alexandria')).toBeNull();
    });

    it('the whole governorate at one price: a new area follows it, at checkout and in the storefront list, with a stable id', () => {
      const whole = originalsOf('Alexandria');
      expect(fee(whole, 'Gleem', 'Alexandria')).toBe(8000);
      const offered = withInheritedAreaRates(whole);
      const gleem = offered.find(r => r.area === 'Gleem')!;
      expect(gleem).toMatchObject({ deliveryFee: 8000, isActive: true, inherited: true });
      expect((gleem as { id: string }).id).toBe(
        (withInheritedAreaRates(whole).find(r => r.area === 'Gleem') as { id: string }).id
      );
      expect(offered.filter(r => 'inherited' in r).length).toBeGreaterThan(30);
      // a different governorate is not opened by it
      expect(fee(whole, 'Abdeen', 'Cairo')).toBeNull();
    });

    it('prices that differ inside a covered governorate keep its new areas shut', () => {
      const split = originalsOf('Alexandria').map((r, i) =>
        i === 0 ? { ...r, deliveryFee: 9000 } : r
      );
      expect(fee(split, 'Gleem', 'Alexandria')).toBeNull();
    });

    it('a closed row of a new area stays closed: it is neither priced nor listed', () => {
      const withClosed = [
        ...originalsOf('Alexandria'),
        row('Alexandria', 'Gleem', { isActive: false }),
      ];
      expect(fee(withClosed, 'Gleem', 'Alexandria')).toBeNull();
      expect(withInheritedAreaRates(withClosed).some(r => r.area === 'Gleem')).toBe(false);
      // its neighbours still follow the governorate
      expect(withInheritedAreaRates(withClosed).some(r => r.area === 'Stanley')).toBe(true);
    });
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
