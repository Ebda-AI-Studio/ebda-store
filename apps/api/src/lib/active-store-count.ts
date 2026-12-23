/**
 * The ONE live store count every cost figure divides by (BILL-CAP-1221: USD 10 per 100 stores a month): stores with status
 * `active` in the store directory (deleted and hidden stores are already out). A failed read throws: unknown is never 0, so each
 * caller decides what unknown means for it.
 */
import { storeDirectory } from '@ebda/database';

export async function countActiveStores(): Promise<number> {
  return (await storeDirectory(s => s.status === 'active')).length;
}
