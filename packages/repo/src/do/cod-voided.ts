import { voidedCodPayment } from '../../../shared/src/cod-voided';
import type { SyncSql } from './sync-sql';

/** The caller has already resolved the order in this store; two rows are enough to rule out a sole COD row. */
export function voidedCodForOrder(db: SyncSql, orderId: string) {
  return voidedCodPayment(
    db.all(
      "SELECT id, provider, status, amount FROM payments WHERE order_id = ? AND provider = 'cod' LIMIT 2",
      [orderId]
    ) as Array<{
      id: string;
      provider: string;
      status: string;
      amount: number;
    }>
  );
}
