import type { BillingInfo } from '../../../components/billing/types';

/**
 * Six visible steps (B2.1). The plan's billing half is rendered INSIDE the `plan` step, so it has no step of its own.
 * Order case: store first. The API creates a store without a plan (POST /onboarding/store defaults the trial choice), and
 * PUT /stores/:id/billing/trial-plan records the real choice afterwards, so no API change is needed.
 */
export type StepKey = 'store' | 'template' | 'product' | 'payment' | 'plan' | 'live';

export const STEP_ORDER: readonly StepKey[] = [
  'store',
  'template',
  'product',
  'payment',
  'plan',
  'live',
];

export interface OnboardingStore {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'inactive' | 'suspended';
  template: string;
  /** The chosen look (registry id), or null for a store that never picked one. */
  look: string | null;
  host: string;
  url: string;
  planCode: string | null;
}

/** What is decided about delivery (API `ShippingService.deliveryChoice`). `custom` = prices set in shipping settings. */
export type DeliveryChoice =
  | { mode: 'none' | 'free' | 'custom' }
  | { mode: 'one_price'; feeMinor: number };

export interface OnboardingState {
  /** `phone` is the private sign-up mobile; setup offers it as the shop contact number, editable. */
  user: { email: string; name: string; emailVerified: boolean; phone?: string | null };
  store: OnboardingStore | null;
  productCount: number;
  codEnabled: boolean;
  delivery: DeliveryChoice;
  billing: BillingInfo | null;
}

export type SlugCheck =
  | { available: true; slug: string; host: string }
  | {
      available: false;
      slug: string;
      host: string;
      reason:
        | 'SLUG_TAKEN'
        | 'SLUG_RESERVED'
        | 'SLUG_PROTECTED'
        | 'SLUG_TOO_SHORT'
        | 'SLUG_TOO_LONG'
        | 'SLUG_INVALID_CHARS'
        | 'SLUG_INVALID_HYPHEN';
    };
