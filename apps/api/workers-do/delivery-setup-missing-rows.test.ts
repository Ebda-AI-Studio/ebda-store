import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

/**
 * DELIVERY-PRICE-BEFORE-OPEN-1, the write of the first setup answer (`setOneDeliveryPrice`) on workerd with a REAL StoreDO: it
 * writes only the area rates that do not exist. A price saved in settings after setup looked and before it wrote stays as saved.
 */
const h = vi.hoisted(() => ({ beforeWrite: null as null | (() => Promise<void>) }));

vi.mock('../src/lib/repo-factory', async orig => {
  const real = await orig<typeof import('../src/lib/repo-factory')>();
  /** Runs `h.beforeWrite` once, right before the first write setup makes, whichever write that is. */
  const first =
    (target: object, fn: (...a: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      const hook = h.beforeWrite;
      h.beforeWrite = null;
      await hook?.();
      return fn.apply(target, args);
    };
  return {
    ...real,
    storeWriter: async (id: string) => {
      const writer = await real.storeWriter(id);
      return new Proxy(writer, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (key === '$transaction') return first(target, value as never);
          if (key !== 'shippingAreaRate') return value;
          return new Proxy(value as object, {
            get(model, op) {
              const fn = Reflect.get(model, op);
              return op === 'createMany' ? first(model, fn) : fn;
            },
          });
        },
      });
    },
  };
});

const realRepo =
  await vi.importActual<typeof import('../src/lib/repo-factory')>('../src/lib/repo-factory');
const { ShippingService } = await import('../src/services/shipping.service');

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const T0 = 1_700_000_000_000;
const STORE = 'delivery-missing-rows-store';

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

describe('the first delivery answer of setup', () => {
  it('keeps a price that settings saved right before the write, and tells the owner', async () => {
    h.beforeWrite = async () => {
      const w = await realRepo.storeWriter(STORE);
      await w.shippingAreaRate.create({
        data: {
          storeId: STORE,
          country: 'Egypt',
          countryAr: 'مصر',
          governorate: 'Cairo',
          governorateAr: 'القاهرة',
          area: 'Maadi',
          areaAr: 'المعادي',
          deliveryFee: 7000,
        },
      });
    };
    const answer = ShippingService.setOneDeliveryPrice(STORE, 6500);
    await expect(answer).rejects.toMatchObject({
      statusCode: 409,
      code: 'DELIVERY_SET_IN_SETTINGS',
    });
    expect(h.beforeWrite).toBeNull();
    const rows = await ShippingService.listAreaRates(STORE);
    expect(rows.filter(r => r.area === 'Maadi').map(r => r.deliveryFee)).toEqual([7000]);
    expect(new Set(rows.filter(r => r.area !== 'Maadi').map(r => r.deliveryFee))).toEqual(
      new Set([6500])
    );
  });
});
