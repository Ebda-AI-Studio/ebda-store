'use client';

import { useCart } from '../contexts/CartContext';
import { cartHasGoldLine } from '../lib/gold-display';
import { deriveAcceptedPaymentBadges, type PaymentBadge } from '../lib/accepted-payment-badges';
import { useStorePaymentConfig } from './useStorePaymentConfig';

/**
 * The ways to pay THIS cart can use, from the store's own config and the same rule checkout applies
 * (`paymentOptionOffered`). `null` = not known yet (loading, failed, demo store): name no way. An empty list
 * = the store enables none for this cart.
 */
export function useCartPaymentBadges(): PaymentBadge[] | null {
  const config = useStorePaymentConfig();
  const { items } = useCart();
  if (!config) return null;
  return deriveAcceptedPaymentBadges(config, { hasGold: cartHasGoldLine(items) });
}
