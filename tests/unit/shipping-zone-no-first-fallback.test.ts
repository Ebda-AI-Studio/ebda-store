/**
 * Found-money 3361: a shop whose delivery zones all name areas used to charge the FIRST zone's price to an address no zone
 * names. Now such an address is NOT matched (checkout answers AREA_NOT_DELIVERABLE); only a zone that lists no areas (the
 * owner's "everywhere" zone) takes it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ zones: [] as any[], rates: [] as any[] }));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    shippingZone: { findMany: async () => h.zones },
    shippingAreaRate: { findMany: async () => h.rates },
  }),
  storeWriter: async () => ({}),
}));

import { ShippingService } from '../../apps/api/src/services/shipping.service';

const zone = (id: string, areas: string[], fee: number) => ({
  id,
  name: id,
  nameAr: null,
  areas,
  areasAr: [],
  deliveryFee: fee,
  freeShippingThreshold: null,
  estimatedDays: null,
  estimatedDaysMin: null,
  estimatedDaysMax: null,
});

beforeEach(() => {
  h.zones = [];
  h.rates = [];
});

describe('ShippingService.calculateShipping: no first-zone price for an unmatched address', () => {
  it('zones that all name areas, an address none names: not matched, nothing charged, the store has zones', async () => {
    h.zones = [zone('z1', ['Tanta'], 7000), zone('z2', ['Giza'], 9000)];
    const q = await ShippingService.calculateShipping('s1', 'Nowhere', 100_00, 'Nowhere');
    expect(q).toMatchObject({ matched: false, storeHasZones: true, zone: null, shippingCost: 0 });
  });

  it('an address a zone names is still priced by that zone', async () => {
    h.zones = [zone('z1', ['Tanta'], 7000), zone('z2', ['Giza'], 9000)];
    const q = await ShippingService.calculateShipping('s1', 'Giza', 100_00, 'Giza');
    expect(q).toMatchObject({ matched: true, shippingCost: 9000, zone: { id: 'z2' } });
  });

  it('a zone with no areas is the "everywhere" zone and takes an unmatched address', async () => {
    h.zones = [zone('z1', ['Tanta'], 7000), zone('z2', [], 3500)];
    const q = await ShippingService.calculateShipping('s1', 'Nowhere', 100_00, 'Nowhere');
    expect(q).toMatchObject({ matched: true, shippingCost: 3500, zone: { id: 'z2' } });
  });

  it('ZONE-REST-OF-EGYPT-1: the single "Egypt" / «مصر» zone every store started with keeps pricing every address (nobody\'s live checkout changes)', async () => {
    for (const name of ['Egypt', 'egypt', 'مصر']) {
      h.zones = [zone('z1', [name], 5000)];
      const q = await ShippingService.calculateShipping('s1', 'Maadi', 100_00, 'Cairo');
      expect(q).toMatchObject({ matched: true, shippingCost: 5000, zone: { id: 'z1' } });
    }
  });

  it('an "Egypt" zone next to a named zone: the named zone wins its places, Egypt takes the rest', async () => {
    h.zones = [zone('z1', ['Giza'], 9000), zone('z2', ['Egypt'], 6000)];
    expect(await ShippingService.calculateShipping('s1', 'Giza', 100_00, 'Giza')).toMatchObject({
      shippingCost: 9000,
    });
    expect(await ShippingService.calculateShipping('s1', 'Siwa', 100_00, 'Matrouh')).toMatchObject({
      matched: true,
      shippingCost: 6000,
    });
  });
});
