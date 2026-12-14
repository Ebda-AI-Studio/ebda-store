import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { EGYPT_GOVERNORATES } from '@ebda/shared';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { storeWriter } from '../src/lib/repo-factory';
import { ShippingService } from '../src/services/shipping.service';
import { ORIGINAL_AREAS } from '../../../packages/shared/src/__tests__/egypt-areas-original';

/**
 * EGYPT-CITIES-1: the list of areas grew (Alexandria > Gleem, ...). A store that set ONE price for all of Egypt before that has
 * a rate row for every ORIGINAL area and none for the new ones; it must still read as "one price", not flip to "custom".
 */
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const T0 = 1_700_000_000_000;
const STORE = 'list-grows-store';

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?2, 'owner', 'do', 'inactive', ?3, ?3)"
  )
    .bind(STORE, `slug-${STORE}`, T0)
    .run();
  await e.STORE_DO.get(e.STORE_DO.idFromName(STORE)).seed({
    products: [],
    store: {
      id: STORE,
      slug: `slug-${STORE}`,
      name: 'Shop',
      currency: 'EGP',
      ownerId: 'owner',
      createdAt: T0,
      updatedAt: T0,
    },
  });
});

const originalRows = (fee: number) =>
  EGYPT_GOVERNORATES.flatMap(g =>
    g.areas
      .filter(a => (ORIGINAL_AREAS[g.code] ?? []).includes(a.en))
      .map(a => ({
        storeId: STORE,
        country: 'Egypt',
        countryAr: 'مصر',
        governorate: g.en,
        governorateAr: g.ar,
        area: a.en,
        areaAr: a.ar,
        deliveryFee: fee,
      }))
  );

describe('a store priced before the list of areas grew', () => {
  it('still reads as one price, and a different price on one old area makes it custom', async () => {
    const w = await storeWriter(STORE);
    await w.shippingAreaRate.createMany({ data: originalRows(6500) });
    expect(await ShippingService.deliveryChoice(STORE)).toEqual({
      mode: 'one_price',
      feeMinor: 6500,
    });

    const gleem = EGYPT_GOVERNORATES.find(g => g.code === 'ALX')!.areas.find(
      a => a.en === 'Gleem'
    )!;
    await w.shippingAreaRate.create({
      data: {
        storeId: STORE,
        country: 'Egypt',
        countryAr: 'مصر',
        governorate: 'Alexandria',
        governorateAr: 'الإسكندرية',
        area: gleem.en,
        areaAr: gleem.ar,
        deliveryFee: 6500,
      },
    });
    expect(await ShippingService.deliveryChoice(STORE)).toEqual({
      mode: 'one_price',
      feeMinor: 6500,
    });

    await w.shippingAreaRate.updateMany({
      where: { storeId: STORE, area: 'Maadi' },
      data: { deliveryFee: 9000 },
    });
    expect(await ShippingService.deliveryChoice(STORE)).toEqual({ mode: 'custom' });
  });

  it('saves every area of the list in one go (the StoreDO takes 200 operations per batch, the list is ~370)', async () => {
    const all = EGYPT_GOVERNORATES.flatMap(g =>
      g.areas.map((a, position) => ({
        country: 'Egypt',
        countryAr: 'مصر',
        governorate: g.en,
        governorateAr: g.ar,
        area: a.en,
        areaAr: a.ar,
        deliveryFee: 7000,
        position,
      }))
    );
    expect(all.length).toBeGreaterThan(200);
    await ShippingService.saveAreaRates(STORE, all);
    const rows = await ShippingService.listAreaRates(STORE);
    expect(rows.length).toBe(all.length);
    expect(new Set(rows.map(r => r.deliveryFee))).toEqual(new Set([7000]));
  });
});
