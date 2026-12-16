/**
 * PLAN-CAPS-1216: the read-only report of every store that is OVER a new plan cap, so the owner knows who the caps touch before they ship.
 *
 * Products live in each store's Durable Object and storage is an R2 listing, so no single SQL query can count them: this walks the stores
 * with bounded concurrency through the same readers the enforcement uses (`getEntitlements` for the plan, `countUsage` for products, `readStorageUsageMb` for storage: an unreadable listing stays null).
 * It compares against PLAN_CAPS (the NEW numbers), not against the stored limits, so it gives the same answer before and after the data
 * migration. Nothing is written. A store whose usage could not be read is listed under `unreadable`, never counted as zero.
 */
import { PLAN_CAPS } from '@ebda/shared';
import { getEntitlements } from './plan-entitlements';
import { countUsage, readStorageUsageMb } from './plan-limit.service';

type CappedPlan = keyof typeof PLAN_CAPS;
const isCappedPlan = (code: string): code is CappedPlan & string => Object.hasOwn(PLAN_CAPS, code);

interface OverCapRow {
  storeId: string;
  plan: CappedPlan;
  products: number;
  productsCap: number;
  storageMb: number;
  storageCapMb: number;
  overProducts: boolean;
  overStorage: boolean;
}

interface PlanCapsReport {
  caps: typeof PLAN_CAPS;
  scanned: number;
  /** stores on a plan with no new cap (hidden or comped rows): not measured */
  uncapped: number;
  over: OverCapRow[];
  /** a store whose plan or usage could not be read: unknown, never zero */
  unreadable: string[];
}

interface PlanCapsDeps {
  plan: (storeId: string) => Promise<string | null>;
  usage: (storeId: string, key: 'maxProducts' | 'maxStorageMb') => Promise<number | null>;
}

const defaultDeps: PlanCapsDeps = {
  // the plan the store is SUBSCRIBED to (a lapsed store falls back to `free` for enforcement, but the caps are about the plan it pays for)
  plan: async storeId => (await getEntitlements(storeId))?.subscribedPlanCode ?? null,
  // storage uses the null-preserving read: the enforcement's own reader fails OPEN to 0, which would show an unreadable store as empty
  // (and fire the "storage ceiling failing open" alert from a report that enforces nothing)
  usage: (storeId, key) =>
    key === 'maxStorageMb' ? readStorageUsageMb(storeId) : countUsage(storeId, key),
};

export async function planCapsReport(
  storeIds: string[],
  deps: PlanCapsDeps = defaultDeps,
  concurrency = 4
): Promise<PlanCapsReport> {
  const report: PlanCapsReport = {
    caps: PLAN_CAPS,
    scanned: 0,
    uncapped: 0,
    over: [],
    unreadable: [],
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, async () => {
      while (next < storeIds.length) {
        const storeId = storeIds[next++]!;
        report.scanned++;
        try {
          const plan = await deps.plan(storeId);
          if (plan === null) {
            report.unreadable.push(storeId);
            continue;
          }
          if (!isCappedPlan(plan)) {
            report.uncapped++;
            continue;
          }
          const [products, storageMb] = await Promise.all([
            deps.usage(storeId, 'maxProducts'),
            deps.usage(storeId, 'maxStorageMb'),
          ]);
          if (products === null || storageMb === null) {
            report.unreadable.push(storeId);
            continue;
          }
          const cap = PLAN_CAPS[plan];
          const overProducts = products > cap.maxProducts;
          const overStorage = storageMb > cap.maxStorageMb;
          if (overProducts || overStorage)
            report.over.push({
              storeId,
              plan,
              products,
              productsCap: cap.maxProducts,
              storageMb,
              storageCapMb: cap.maxStorageMb,
              overProducts,
              overStorage,
            });
        } catch {
          report.unreadable.push(storeId);
        }
      }
    })
  );
  report.over.sort((a, b) => b.products / b.productsCap - a.products / a.productsCap);
  return report;
}
