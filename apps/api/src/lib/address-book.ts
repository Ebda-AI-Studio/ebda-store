/**
 * Writes to a shopper's address book. Each is ONE operation of the store's own database (packages/repo/src/do/address-book.ts),
 * which decides the single default address in the same transaction; callers never count or clear defaults themselves.
 */
import { AppError } from '../middleware/error-handler';
import { backendFor, storeDo } from './store-backend';

interface AddressStub {
  addressOp(
    storeId: string,
    op: string,
    argsJson: string
  ): Promise<
    { ok: true; json: string } | { ok: false; code: string; status: number; message: string }
  >;
}

type AddressData = Record<string, unknown> & { isDefault?: boolean };

async function call<T>(
  storeId: string,
  op: 'create' | 'update' | 'remove',
  args: { userId: string; id?: string; data?: AddressData }
): Promise<T> {
  await backendFor(storeId); // an unknown, removed or unreadable store is refused here (404 / 410 / 503)
  const { encodeRpc, decodeRpc } = await import('@ebda-src/repo');
  const stub = storeDo(storeId) as unknown as AddressStub;
  const r = await stub.addressOp(storeId, op, encodeRpc(args));
  if (!r.ok) throw new AppError(r.status, r.code, r.message);
  return decodeRpc<T>(r.json);
}

export const createAddress = (storeId: string, userId: string, data: AddressData) =>
  call<Record<string, unknown>>(storeId, 'create', { userId, data });

export const updateAddress = (storeId: string, userId: string, id: string, data: AddressData) =>
  call<Record<string, unknown>>(storeId, 'update', { userId, id, data });

export const removeAddress = (storeId: string, userId: string, id: string) =>
  call<{ id: string }>(storeId, 'remove', { userId, id });
