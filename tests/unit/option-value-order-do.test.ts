/**
 * Order of sizes through the real VariantService on the StoreDO schema: a size added later goes to its natural place, a hand
 * order is stored and kept, a new size never moves what the merchant set, another shop cannot reorder this one's values,
 * and the admin read and the public read show the same order.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';

const raw = openSqlite();
const base = createPrismaLite(META, nodeSqlRunner(raw), 'store-do', { unscoped: true }) as any;
// the batches the service sends, kept to see what goes in one
const batches: unknown[][] = [];
const lite = new Proxy(base, {
  get: (t, k) =>
    k === '$transaction'
      ? (ops: unknown[], ...rest: unknown[]) => {
          batches.push(ops);
          return t.$transaction(ops, ...rest);
        }
      : t[k as string],
}) as any;
const busts = vi.hoisted(() => ({ n: 0 }));

vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => lite,
  storeDb: async () => lite,
  storeMoney: async () => ({}),
  storeStock: async () => null,
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateStoreProductCaches: async () => void busts.n++,
}));
vi.mock('../../apps/api/src/lib/wa/catalog-state', () => ({ notifyCatalogChanged: () => {} }));
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  deleteR2ObjectIfOrphan: async () => undefined,
}));

import { VariantService } from '../../apps/api/src/services/variant.service';

const ins = (id: string, store: string) =>
  raw
    .prepare(
      `INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('${id}', '${store}', 't', '${id}', 10000, 'active')`
    )
    .run();
beforeAll(() => {
  ins('pa', 'shop-a');
  ins('pb', 'shop-b');
});

const shown = async (store: string, product: string) =>
  (await VariantService.getProductVariants(store, product)).options[0].values.map(v => v.value);

describe('sizes order (StoreDO schema)', () => {
  it('a product that exists today with plain sizes added M, L, S shows S, M, L', async () => {
    await VariantService.addOption('shop-a', 'pa', {
      name: 'Size',
      values: [{ value: 'M' }, { value: 'L' }, { value: 'S' }],
    });
    expect(await shown('shop-a', 'pa')).toEqual(['S', 'M', 'L']);
  });

  it('a size added later is placed by itself; colours keep the order they were added', async () => {
    const opt = (await VariantService.getProductVariants('shop-a', 'pa')).options[0];
    await VariantService.addOptionValue('shop-a', 'pa', opt.id, { value: 'XS' });
    await VariantService.addOptionValue('shop-a', 'pa', opt.id, { value: 'XL' });
    expect(await shown('shop-a', 'pa')).toEqual(['XS', 'S', 'M', 'L', 'XL']);
    await VariantService.addOption('shop-a', 'pa', {
      name: 'Colour',
      values: [{ value: 'Red' }, { value: 'Blue' }, { value: 'Green' }],
    });
    const colour = (await VariantService.getProductVariants('shop-a', 'pa')).options[1];
    expect(colour.values.map(v => v.value)).toEqual(['Red', 'Blue', 'Green']);
  });

  it('a hand order is stored, kept, and a new size does not move it', async () => {
    const opt = (await VariantService.getProductVariants('shop-a', 'pa')).options[0];
    const byName = new Map(opt.values.map(v => [v.value, v.id]));
    const hand = ['L', 'M', 'S', 'XS', 'XL'];
    await VariantService.reorderOptionValues(
      'shop-a',
      'pa',
      opt.id,
      hand.map(n => byName.get(n)!)
    );
    expect(await shown('shop-a', 'pa')).toEqual(hand);
    await VariantService.addOptionValue('shop-a', 'pa', opt.id, { value: 'XXL' });
    // XXL is larger than everything: it goes last; the merchant's L, M, S, XS, XL stays as set
    expect(await shown('shop-a', 'pa')).toEqual([...hand, 'XXL']);
    await VariantService.addOptionValue('shop-a', 'pa', opt.id, { value: 'XXS' });
    // XXS is smaller than all: first; the rest keep the hand order
    expect(await shown('shop-a', 'pa')).toEqual(['XXS', ...hand, 'XXL']);
  });

  it('a reorder that does not name exactly the values of the option is refused and changes nothing', async () => {
    const opt = (await VariantService.getProductVariants('shop-a', 'pa')).options[0];
    const before = await shown('shop-a', 'pa');
    await expect(
      VariantService.reorderOptionValues('shop-a', 'pa', opt.id, [opt.values[0].id])
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      VariantService.reorderOptionValues('shop-a', 'pa', opt.id, [
        ...opt.values.map(v => v.id).slice(1),
        '00000000-0000-4000-8000-000000000000',
      ])
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await shown('shop-a', 'pa')).toEqual(before);
  });

  it("another shop cannot reorder this shop's values", async () => {
    await VariantService.addOption('shop-b', 'pb', {
      name: 'Size',
      values: [{ value: 'S' }, { value: 'M' }],
    });
    const a = (await VariantService.getProductVariants('shop-a', 'pa')).options[0];
    const before = await shown('shop-a', 'pa');
    await expect(
      VariantService.reorderOptionValues(
        'shop-b',
        'pb',
        a.id,
        a.values.map(v => v.id)
      )
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await shown('shop-a', 'pa')).toEqual(before);
  });

  it('a reorder busts the public product cache', async () => {
    const opt = (await VariantService.getProductVariants('shop-b', 'pb')).options[0];
    const n = busts.n;
    await VariantService.reorderOptionValues(
      'shop-b',
      'pb',
      opt.id,
      [...opt.values.map(v => v.id)].reverse()
    );
    expect(busts.n).toBeGreaterThan(n);
    expect(await shown('shop-b', 'pb')).toEqual(['M', 'S']);
  });

  it('a size added to a hand order: the neighbours that shift and the new value go in ONE batch', async () => {
    const opt = (await VariantService.getProductVariants('shop-a', 'pa')).options[0];
    batches.length = 0;
    await VariantService.addOptionValue('shop-a', 'pa', opt.id, { value: 'XXXS' });
    expect(batches).toHaveLength(1);
    // at least one neighbour shifted, plus the create: more than one write in the batch
    expect(batches[0].length).toBeGreaterThan(1);
    expect((await shown('shop-a', 'pa'))[0]).toBe('XXXS');
  });
});
