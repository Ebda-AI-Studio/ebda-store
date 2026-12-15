'use client';

/**
 * AffiliateTracker: renders nothing. Mount once in the root layout inside StoreProvider/ConsentProvider.
 * The capture rules (consent-gated, Ruling CONSENT-AFFILIATE-1) live in lib/affiliate-referral.ts.
 */
import { useAffiliateReferral } from '../lib/affiliate-referral';

export function AffiliateTracker() {
  useAffiliateReferral();
  return null;
}
