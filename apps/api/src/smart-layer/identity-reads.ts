/** The reads behind target-identity.ts, apart from its rules: the records of one store that could be mistaken for each other. Store-scoped like every other read. */
import { storeDb } from '../lib/repo-factory';

type Rec = Record<string, unknown>;
const NAMES = { id: true, name: true, nameAr: true } as const;
export async function identityRows(
  storeId: string,
  kind: 'productNames' | 'product' | 'category' | 'promotion' | 'area',
  where: Rec = {}
): Promise<Rec[]> {
  const db = await storeDb(storeId);
  const q = { where: { ...where, storeId } as never };
  if (kind === 'productNames') return db.product.findMany({ ...q, select: NAMES });
  if (kind === 'product') return db.product.findMany(q);
  if (kind === 'category')
    return db.category.findMany({ ...q, select: { ...NAMES, parentId: true } });
  if (kind === 'area') return db.shippingAreaRate.findMany(q);
  return db.promotion.findMany({
    ...q,
    select: { ...NAMES, type: true, value: true, startsAt: true, expiresAt: true },
  });
}
