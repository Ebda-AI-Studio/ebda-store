/**
 * Temporary, read-only (GROUP-A-1222, question 16): how many shops would have web push on once the web push switch is
 * fixed, and how many shopper devices they hold. Totals only, never a store id or a name. Remove this file and its step
 * in `search-log-purge-daily` once the totals were read.
 */
import { storeDirectory, withoutHiddenStores } from '@ebda/database';
import { runInStoreCtx } from '../lib/jobs/store-db';
import { storeRepo } from '../lib/repo-factory';
import { storeHasNoDataHere } from '../lib/store-pg-gone';

export interface PushShopperCount {
  shopsOn: number;
  shopsWithDevices: number;
  shopperDevices: number;
  /** Shops whose rows could not be read: the three totals above are short by these. */
  unreadShops: number;
}

export async function countPushShoppersAcrossStores(): Promise<PushShopperCount> {
  const storeIds = (await withoutHiddenStores(() => storeDirectory())).map(s => s.id);
  const total: PushShopperCount = {
    shopsOn: 0,
    shopsWithDevices: 0,
    shopperDevices: 0,
    unreadShops: 0,
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, storeIds.length) }, async () => {
      while (next < storeIds.length) {
        const storeId = storeIds[next++];
        try {
          if (await storeHasNoDataHere(storeId)) continue;
          // null = push is off for this shop
          const devices = await runInStoreCtx(storeId, async () => {
            const { db } = await storeRepo(storeId);
            const rows = await db.notificationConfig.findMany({
              where: { storeId, channel: { in: ['push', 'push_notifications'] } },
              select: { enabled: true },
            });
            if (rows.length === 0 || rows.some(r => !r.enabled)) return null;
            return db.pushSubscription.count({ where: { storeId, audience: 'storefront' } });
          });
          if (devices === null) continue;
          total.shopsOn += 1;
          if (devices > 0) total.shopsWithDevices += 1;
          total.shopperDevices += devices;
        } catch {
          total.unreadShops += 1;
        }
      }
    })
  );
  return total;
}
