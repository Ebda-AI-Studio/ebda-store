/**
 * Body of POST /stores/:storeId/orders/:orderId/partial-refund. The refund is committed before its after-effects (books,
 * notifications) run; when those fail, ReturnService returns the completed return flagged `needsAttention`. The route used
 * to drop that flag, so the admin saw a clean success for a refund whose journal might be missing. It now passes it on.
 */
export interface PartialRefundResult {
  id: string;
  returnNumber: string;
  refundAmount: number;
  needsAttention?: boolean;
  attentionReason?: string;
}

export function partialRefundBody(ret: PartialRefundResult, replayed: boolean) {
  return {
    returnId: ret.id,
    returnNumber: ret.returnNumber,
    refundAmount: ret.refundAmount,
    replayed,
    ...(ret.needsAttention ? { needsAttention: true, attentionReason: ret.attentionReason } : {}),
  };
}
