/**
 * One reader of "where does this parcel go" for every way an order is placed. Each fixture has the
 * address shape that source really stores.
 */
import { describe, expect, it } from 'vitest';
import { readDestination } from '@api/services/carriers/destination';

describe('readDestination', () => {
  it.each([
    [
      'shop checkout (governorate, city empty)',
      {
        governorate: 'Cairo',
        governorateAr: 'القاهرة',
        area: 'Maadi',
        areaAr: 'المعادي',
        city: '',
      },
      { state: 'Cairo', area: 'Maadi', areaAr: 'المعادي' },
    ],
    [
      'admin, order by phone (city repeats the governorate)',
      { governorate: 'Giza', city: 'Giza', area: 'Dokki' },
      { state: 'Giza', area: 'Dokki' },
    ],
    ['Ebda Chat (area only)', { area: 'Dokki', country: 'EG' }, { state: 'Giza', area: 'Dokki' }],
    [
      'assistant (a district in city)',
      { city: 'Smouha', state: '' },
      { state: 'Alexandria', area: 'Smouha' },
    ],
    [
      'Ebda Chat (an Alexandria district that checkout offered first: Laurent, then Gleem)',
      { area: 'Laurent', country: 'EG' },
      { state: 'Alexandria', area: 'Laurent' },
    ],
    [
      'Ebda Chat (Gleem, added by EGYPT-CITIES-1)',
      { area: 'Gleem' },
      { state: 'Alexandria', area: 'Gleem' },
    ],
    [
      'assistant (a governorate in city)',
      { city: 'Cairo', state: '' },
      { state: 'Cairo', area: undefined },
    ],
    [
      'Giza as the city of the governorate Giza (also an area of the list since EGYPT-CITIES-1)',
      { city: 'Giza', state: '' },
      { state: 'Giza', city: 'Giza' },
    ],
    [
      'older order (state and city)',
      { state: 'Giza', city: 'Dokki' },
      { state: 'Giza', area: 'Dokki' },
    ],
  ])('%s', (_source, address, expected) => {
    expect(readDestination(address)).toMatchObject(expected);
  });

  it('does not invent a governorate for an area it does not know', () => {
    expect(readDestination({ area: 'Somewhere odd' }).state).toBeUndefined();
    expect(readDestination(null)).toMatchObject({ city: '', state: undefined, area: undefined });
  });
});
