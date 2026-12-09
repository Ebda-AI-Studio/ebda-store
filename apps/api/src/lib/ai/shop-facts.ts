/**
 * The delivery facts an AI text may rest on (TRUE-FACTS-1), read from the shop's own delivery settings:
 * the countries it really delivers to. No settings = no delivery words. Fee, time, free-over amount and return
 * window are deliberately NOT read: texts must not repeat facts that change (the shipping and returns pages own them).
 */
import type { ShopFacts } from './true-facts';

type Db = {
  shippingZone: { count: (a: { where: Record<string, unknown> }) => Promise<number> };
  shippingAreaRate: {
    findMany: (a: {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    }) => Promise<Array<{ country: string | null }>>;
  };
};

const COUNTRY_EN: Record<string, string> = { مصر: 'Egypt', egypt: 'Egypt' };

export async function loadShopFacts(db: unknown, storeId: string): Promise<ShopFacts> {
  const d = db as Db;
  const [zones, rates] = await Promise.all([
    d.shippingZone.count({ where: { storeId, isActive: true } }),
    d.shippingAreaRate.findMany({ where: { storeId, isActive: true }, select: { country: true } }),
  ]);
  const countries = new Set<string>();
  // Zones name Egyptian areas and cities.
  if (zones > 0) countries.add('Egypt');
  for (const r of rates) {
    const c = (r.country ?? '').trim();
    if (c) countries.add(COUNTRY_EN[c.toLowerCase()] ?? c);
  }
  return { deliversIn: [...countries] };
}
