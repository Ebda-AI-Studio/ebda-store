/**
 * "We Accept" badges for the cart page, derived from the store's ACTUAL
 * `/payments/config` response — never a static guess.
 *
 * Bug: a COD-only store (no Paymob/Kashier configured) showed Visa,
 * Mastercard, Meeza and Fawry marks regardless, because the cart fell back
 * to a hardcoded list whenever `store.settings.acceptedPaymentMethods` was
 * unset (true for most stores — it's a rarely-touched override). The
 * checkout's own payment-method picker (`PaymentStep`) already refuses to do
 * this ("that list was a visual mock and showed payment options the backend
 * would 400 on"); the cart page is the same defect class fixed the same way.
 *
 * Reads the SPECIFIC enabled methods (`config.methods`, keyed by provider —
 * same shape `apps/api/src/routes/payment.routes.ts`'s `loadCheckoutPaymentConfig`
 * builds from `enabledMethods()`/`METHOD_LABELS`), not just which providers
 * are turned on: a merchant who only enabled Meeza on Paymob (common in
 * Egypt — cheaper fees than a full card gateway) gets a "Meeza" badge, not a
 * generic "Card" one that overclaims a capability they didn't turn on.
 */

import { goldPrepaidOnlyFrom, paymentOptionOffered } from './gold-display';

export interface PaymentMethodEntry {
  code: string;
  name?: string;
  nameAr?: string;
}

export interface PaymentConfigResponse {
  /** The online providers the store has switched on (card / wallet), by id. */
  providers?: string[];
  methods?: Record<string, PaymentMethodEntry[]>;
  cod?: { displayName?: string | null; displayNameAr?: string | null } | null;
  instapay?: { displayName?: string | null; displayNameAr?: string | null } | null;
  /** SHARIA-GOLD-1: absent means true (gold is paid in full online). */
  goldPrepaidOnly?: boolean;
}

export interface PaymentBadge {
  /** Method code the mark is drawn from (packages/shared payment-marks.ts). */
  code: string;
  label: string;
  labelAr: string;
}

/** Mirrors `METHOD_LABELS` in `apps/api/src/services/payment-providers/provider-methods.ts`. */
const METHOD_BADGES: Record<string, PaymentBadge> = {
  card: { code: 'card', label: 'Card', labelAr: 'بطاقة' },
  meeza: { code: 'meeza', label: 'Meeza', labelAr: 'ميزة' },
  wallet: { code: 'wallet', label: 'Mobile wallet', labelAr: 'محفظة إلكترونية' },
  valu: { code: 'valu', label: 'valU installments', labelAr: 'تقسيط فاليو' },
  payatfawry: { code: 'payatfawry', label: 'Pay at Fawry', labelAr: 'ادفع في فوري' },
};

/**
 * True only when the store's own config shows an online way to pay (a card / wallet provider). Cash on delivery and
 * InstaPay are not a gateway. Unknown (`null`) is false: a standard legal text then makes no claim about one.
 */
export function takesOnlinePayments(config: PaymentConfigResponse | null): boolean {
  if (!config) return false;
  if ((config.providers ?? []).length > 0) return true;
  return Object.values(config.methods ?? {}).some(
    entries => Array.isArray(entries) && entries.length > 0
  );
}

/**
 * The ways to pay THIS cart can use: the store's enabled methods, minus what checkout hides for this cart
 * (`paymentOptionOffered`, the one rule checkout's picker uses too). `cart.hasGold` is false for a cart without gold.
 */
export function deriveAcceptedPaymentBadges(
  config: PaymentConfigResponse,
  cart: { hasGold: boolean } = { hasGold: false }
): PaymentBadge[] {
  const ctx = {
    hasGold: cart.hasGold,
    goldPrepaidOnly: goldPrepaidOnlyFrom(config.goldPrepaidOnly),
  };
  const badges: PaymentBadge[] = [];
  const seen = new Set<string>();
  const methodsByProvider =
    config.methods && typeof config.methods === 'object' ? config.methods : {};

  for (const [provider, entries] of Object.entries(methodsByProvider)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const code = entry?.code;
      if (typeof code !== 'string' || seen.has(code)) continue;
      const badge = Object.prototype.hasOwnProperty.call(METHOD_BADGES, code)
        ? METHOD_BADGES[code]
        : undefined;
      if (!badge) continue; // unknown/future code — never guess a label
      if (!paymentOptionOffered(`${provider}:${code}`, ctx)) continue;
      seen.add(code);
      badges.push(badge);
    }
  }

  if (config.cod && paymentOptionOffered('cod', ctx))
    badges.push({
      code: 'cod',
      label: config.cod.displayName || 'Cash on Delivery',
      labelAr: config.cod.displayNameAr || 'الدفع عند الاستلام',
    });
  if (config.instapay)
    badges.push({
      code: 'instapay',
      label: config.instapay.displayName || 'InstaPay',
      labelAr: config.instapay.displayNameAr || 'إنستاباي',
    });
  return badges;
}
