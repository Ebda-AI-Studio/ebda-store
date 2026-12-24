/**
 * The operations of gateway-payouts.ts by name (row 629), for `STOCK_OP_NAMES`. A module of its own with no imports: stock-ops.ts
 * reads it while it loads, and gateway-payouts.ts reaches stock-ops.ts again through ledger.ts. `do-stock-books.test.ts` keeps
 * the names equal to the operations.
 */
export const GATEWAY_PAYOUT_OP_NAMES = [
  'importGatewayPayout',
  'undoGatewayPayout',
  'listGatewayPayouts',
  'gatewayPayoutLines',
  'gatewayPayoutTwin',
  'settleGatewayPayoutLine',
  'unsettleGatewayPayoutLine',
] as const;
