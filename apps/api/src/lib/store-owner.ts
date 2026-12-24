/**
 * Whose stores a store list covers: one owner id, or `ALL_STORES`. Any other empty value throws `STORE_OWNER_REQUIRED`.
 */
import { AppError } from '../middleware/error-handler';

export const ALL_STORES: unique symbol = Symbol('all-stores');
export type StoreOwner = string | typeof ALL_STORES;

/** The owner id to filter by, or `undefined` for `ALL_STORES`. */
export function ownerFilter(owner: StoreOwner): string | undefined {
  if (owner === ALL_STORES) return undefined;
  if (typeof owner !== 'string' || owner === '')
    throw new AppError(403, 'STORE_OWNER_REQUIRED', 'A store owner is required');
  return owner;
}
