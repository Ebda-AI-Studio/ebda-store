import {
  isInBaseline,
  lowestPlanForFeature,
  publicPlanForStorePlan,
  type FeatureKey,
  type StorePlan,
} from '@ebda/shared';
import { isAiEligiblePlan } from '../../lib/ai-plan-eligibility';
import { withStoreDb } from '../../lib/jobs/store-db';
import { readStorePlan } from '../../lib/store-plan';
import { featureService } from '../feature.service';

export type StockScanKind = 'reorder' | 'low-stock' | 'deadstock';

/**
 * `ai`: the scan spends AI budget. `inventory.basic` is in the `free` baseline so a lapsed merchant can still see their stock; it
 * must not buy them AI spend. Reorder is NOT gated on `inventory.purchase_orders`: that key is the whole purchase-order module.
 */
const RULES: Record<StockScanKind, { feature: FeatureKey; ai: boolean }> = {
  reorder: { feature: 'inventory.basic', ai: true },
  'low-stock': { feature: 'inventory.stock_alerts', ai: false },
  deadstock: { feature: 'inventory.basic', ai: true },
};

export interface StockScanRefusal {
  allowed: false;
  reason: 'feature_disabled' | 'plan_ineligible';
  feature: FeatureKey;
  plan: StorePlan | null;
  /** The sold plan that includes the scan. Null when the plan is not the cause (the feature was switched off for this store). */
  upgradeTo: { code: string; nameEn: string; nameAr: string } | null;
}
export type StockScanGate = { allowed: true } | StockScanRefusal;

function soldPlan(tier: StorePlan | null): StockScanRefusal['upgradeTo'] {
  const plan = tier && publicPlanForStorePlan(tier);
  return plan ? { code: plan.code, nameEn: plan.en, nameAr: plan.ar } : null;
}

/**
 * May this store run this on-demand scan? The ONE rule: the "scan now" routes, the on-demand jobs and the screens all ask here, so
 * a route can never answer "running" for a scan its job then skips. No super_admin bypass, because the job has none either.
 */
export async function stockScanGate(storeId: string, kind: StockScanKind): Promise<StockScanGate> {
  const { feature, ai } = RULES[kind];
  const enabled = await featureService.isFeatureEnabled(storeId, feature);
  if (enabled && !ai) return { allowed: true };

  const store = await withStoreDb(storeId, db => readStorePlan(db as never, storeId));
  const plan = (store?.plan ?? null) as StorePlan | null;
  if (!enabled) {
    const planLacksIt = plan !== null && !isInBaseline(plan, feature);
    return {
      allowed: false,
      reason: 'feature_disabled',
      feature,
      plan,
      upgradeTo: planLacksIt ? soldPlan(lowestPlanForFeature(feature)) : null,
    };
  }
  if (plan === null || !isAiEligiblePlan(plan))
    return {
      allowed: false,
      reason: 'plan_ineligible',
      feature,
      plan,
      upgradeTo: soldPlan('starter'),
    };
  return { allowed: true };
}
