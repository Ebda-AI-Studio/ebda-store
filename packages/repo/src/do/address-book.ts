import { decodeRpc, encodeRpc } from '../rpc/codec';

/**
 * A shopper's address book on the StoreDO. The rule "a shopper who has an address has exactly ONE default" is decided here, in
 * the same transaction as the write: a caller never counts or clears beforehand.
 *
 * The winner after a write:
 *   - the address the shopper marked as default in this write;
 *   - otherwise the default they already had; of several (rows from before this rule) the newest, which is the one the address
 *     list and the checkout already put first;
 *   - otherwise their newest address.
 * An address whose mark is taken off in this write wins only when there is no other. The losers keep their row and lose the
 * mark: nothing here deletes an address except `remove`, and that deletes only the one it was asked for.
 */

type Row = Record<string, unknown> & { id: string };
interface AddressDelegate {
  findFirst(args: Record<string, unknown>): PromiseLike<Row | null>;
  create(args: Record<string, unknown>): PromiseLike<Row>;
  update(args: Record<string, unknown>): PromiseLike<Row>;
  updateMany(args: Record<string, unknown>): PromiseLike<{ count: number }>;
  delete(args: Record<string, unknown>): PromiseLike<Row>;
}
interface AddressTx {
  address: AddressDelegate;
}
/** The slice of the store's prisma-lite client this needs. */
export interface AddressBookClient {
  $transaction<T>(fn: (tx: AddressTx) => Promise<T>): Promise<T>;
}

const ADDRESS_OPS: readonly string[] = ['create', 'update', 'remove'];

export type AddressAnswer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; message: string };

interface AddressArgs {
  userId: string;
  /** `update` and `remove`: the address. */
  id?: string;
  /** `create` and `update`: the columns to write. `isDefault` is a wish, answered by `keepOneDefault`. */
  data?: Record<string, unknown> & { isDefault?: boolean };
}

/** Leaves exactly one default among the shopper's addresses. `prefer` wins outright; `avoid` wins only when it is alone. */
async function keepOneDefault(
  tx: AddressTx,
  userId: string,
  wish: { prefer?: string; avoid?: string } = {}
): Promise<void> {
  const keep =
    wish.prefer ??
    (
      await tx.address.findFirst({
        where: { userId, ...(wish.avoid !== undefined && { id: { not: wish.avoid } }) },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      })
    )?.id ??
    wish.avoid;
  if (keep === undefined) return; // no address left
  await tx.address.updateMany({
    where: { userId, isDefault: true, id: { not: keep } },
    data: { isDefault: false },
  });
  await tx.address.updateMany({
    where: { userId, isDefault: false, id: keep },
    data: { isDefault: true },
  });
}

const NOT_FOUND = {
  ok: false,
  code: 'NOT_FOUND',
  status: 404,
  message: 'Address not found',
} as const;
const INVALID = {
  ok: false,
  code: 'INVALID_ADDRESS_OP',
  status: 400,
  message: 'Invalid address operation',
} as const;

const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** One operation = one transaction. A refusal is an ANSWER and writes nothing. */
export async function answerAddressOp(
  client: AddressBookClient,
  op: string,
  argsJson: string
): Promise<AddressAnswer> {
  const { userId, id, data } = decodeRpc<AddressArgs>(argsJson);
  if (!ADDRESS_OPS.includes(op) || !filled(userId)) return INVALID;
  if (op === 'create' ? !data : !filled(id)) return INVALID;
  const { isDefault, ...columns } = data ?? {};

  return client.$transaction(async (tx): Promise<AddressAnswer> => {
    const reread = async (which: string): Promise<AddressAnswer> => ({
      ok: true,
      json: encodeRpc(await tx.address.findFirst({ where: { id: which, userId } })),
    });

    if (op === 'create') {
      const made = await tx.address.create({ data: { ...columns, userId, isDefault: false } });
      await keepOneDefault(tx, userId, isDefault ? { prefer: made.id } : {});
      return reread(made.id);
    }

    const target = id as string;
    if (!(await tx.address.findFirst({ where: { id: target, userId } }))) return NOT_FOUND;

    if (op === 'remove') {
      await tx.address.delete({ where: { id: target, userId } });
      await keepOneDefault(tx, userId);
      return { ok: true, json: encodeRpc({ id: target }) };
    }

    if (Object.keys(columns).length > 0)
      await tx.address.update({ where: { id: target, userId }, data: columns });
    await keepOneDefault(
      tx,
      userId,
      isDefault === undefined ? {} : isDefault ? { prefer: target } : { avoid: target }
    );
    return reread(target);
  });
}
