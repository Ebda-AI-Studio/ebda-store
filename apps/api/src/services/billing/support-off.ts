/**
 * The ONE billing-side reader of a super-admin "off" override (Ruling SF-EXPIRY-1). An override past its `expiresAt`
 * is inert, so a time-boxed "off" must stop blocking a quote, a grant and a renewal the moment it expires. Every
 * billing reader goes through here so none can drift from the feature map's `isOverrideExpired` rule.
 */
import { isOverrideExpired } from '@ebda/shared';

type Db = {
  storeFeature: {
    findFirst(args: {
      where: { storeId: string; featureKey: string; enabled: boolean };
      select: { expiresAt: true };
    }): Promise<{ expiresAt?: Date | null } | null>;
  };
};

/** True when support has an UNEXPIRED "off" on this feature for this store. */
export async function hasActiveSupportOff(
  tx: unknown,
  storeId: string,
  featureKey: string,
  nowMs: number = Date.now()
): Promise<boolean> {
  const row = await (tx as Db).storeFeature.findFirst({
    where: { storeId, featureKey, enabled: false },
    select: { expiresAt: true },
  });
  return !!row && !isOverrideExpired(row.expiresAt, nowMs);
}
