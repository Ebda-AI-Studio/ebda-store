/**
 * Body of POST /stores/:storeId/orders/:orderId/partial-refund. The refund is committed before its after-effects (books,
 * notifications) run; when those fail, ReturnService returns the completed return flagged `needsAttention`. The route used
 * to drop that flag, so the admin saw a clean success for a refund whose journal might be missing. It now passes it on.
 */
export interface PartialRefundResult {
  id: string;
  returnNumber: string;
  refundAmount: number;
  /** where the money went; absent on a replayed answer stored by an older version */
  refund?: { outside: number; wallet: number } | null;
  needsAttention?: boolean;
  attentionReason?: string;
}

export function partialRefundBody(ret: PartialRefundResult, replayed: boolean) {
  return {
    returnId: ret.id,
    returnNumber: ret.returnNumber,
    // all that went back to the customer, and how much of it to the customer wallet
    refundAmount: ret.refund ? ret.refund.outside + ret.refund.wallet : ret.refundAmount,
    walletAmount: ret.refund?.wallet ?? 0,
    replayed,
    ...(ret.needsAttention ? { needsAttention: true, attentionReason: ret.attentionReason } : {}),
  };
}
