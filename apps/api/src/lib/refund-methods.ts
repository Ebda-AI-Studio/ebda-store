/**
 * The refund methods a return can be completed with, in a module with no
 * imports so both the returns service and the GL poster can read the same
 * set (the poster picks the account a partial return credits from it — owner
 * decision 2026-10-01, see docs/RULINGS.md M1-8).
 *
 * Refund methods that mean "send the money back through the payment provider".
 * They drifted apart once already: the service matched `'gateway'` and
 * `'original_payment'` while the admin has always sent `'original'`, so the
 * gateway branch was unreachable and the failure was silent — an unknown
 * method simply fell through to the manual path, which looks like a successful
 * completion.
 */
export const GATEWAY_REFUND_METHODS = ['original', 'gateway', 'original_payment'] as const;

/** Every method the completion endpoint accepts. Anything else is rejected. */
export const REFUND_METHODS = [
  ...GATEWAY_REFUND_METHODS,
  'store_credit',
  'bank_transfer',
  'cash',
  'manual',
] as const;

export function isGatewayRefundMethod(method: string | null | undefined): boolean {
  return (GATEWAY_REFUND_METHODS as readonly string[]).includes(method ?? '');
}

/**
 * How a refund is given back, for the words of the customer's refund mail: from the refund's OWN method (a return's `refundMethod`), never
 * from what the order was paid with. A cash-on-delivery order refunded by bank transfer is `bank`, not "no bank involved". A refund through the
 * gateway is `provider` (also for a COD order that somehow has one); no method on a cash-on-delivery order = `unknown` (the shop says how);
 * no method on any other order = undefined (the provider wording of before).
 */
export type RefundHow = 'provider' | 'cash' | 'bank' | 'store_credit' | 'unknown';
export function refundHowOf(
  method: string | null | undefined,
  orderPaymentProvider: string | null | undefined
): RefundHow | undefined {
  const cod = ['cod', 'cash', 'cash_on_delivery'].includes(
    String(orderPaymentProvider ?? '').toLowerCase()
  );
  if (isGatewayRefundMethod(method)) return 'provider';
  if (method === 'cash') return 'cash';
  if (method === 'bank_transfer') return 'bank';
  if (method === 'store_credit') return 'store_credit';
  if (method === 'manual') return 'unknown';
  return cod ? 'unknown' : undefined;
}

/**
 * Wallet ledger idempotency key for the part of a gateway refund that goes
 * back to the customer wallet because the order was partly paid from it
 * (#1956). Distinct from `return-credit:<id>` (store credit chosen as the
 * method), so the two can never replay into each other.
 */
export function returnWalletShareKey(returnId: string): string {
  return `return-wallet-share:${returnId}`;
}
export const RETURN_WALLET_SHARE_KEY_PREFIX = 'return-wallet-share:';

/**
 * `order/refunded` refundKey (and GL key suffix) for a partial refund made
 * outside a return: one ledger entry per provider refund id (#1209, #1455).
 */
export function amountOnlyRefundKey(providerRefundId: string): string {
  return `refund:${providerRefundId}`;
}

/** What `ReturnService.refundPreview` says one method gives back (piastres); null = the original payment cannot take it. */
export function refundOfMethod(
  p: {
    recordedAmount: number;
    walletBack?: number;
    storeCreditToWallet?: number | null;
    gateway?: { available?: boolean; amount?: number | null; walletShare?: number } | null;
  },
  method: string
): { outside: number; wallet: number } | null {
  if (isGatewayRefundMethod(method))
    return p.gateway?.available && typeof p.gateway.amount === 'number'
      ? { outside: p.gateway.amount, wallet: p.gateway.walletShare ?? 0 }
      : null;
  if (method === 'store_credit' && typeof p.storeCreditToWallet === 'number')
    return { outside: 0, wallet: p.storeCreditToWallet };
  return { outside: p.recordedAmount, wallet: p.walletBack ?? 0 };
}
