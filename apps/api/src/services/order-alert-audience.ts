/** Who is told about a shop's new order: its owner and its staff as they are NOW. The server decides this, by person. */
import { getAccountsBrief } from '../lib/identity-client';
import { gateRead, inAccessScope, onAccessD1 } from './platform/access-d1';

const MAX_STAFF = 500;

export async function orderAlertUserIds(storeId: string): Promise<string[]> {
  if (await onAccessD1()) {
    const gate = await gateRead(storeId, null);
    const staff = (await inAccessScope(storeId, tx =>
      tx.storeStaff.findMany({ where: { storeId }, select: { userId: true }, take: MAX_STAFF })
    )) as Array<{ userId: string }>;
    const ids = [...(gate ? [gate.store.ownerId] : []), ...staff.map(s => s.userId)];
    const active = new Set(
      (await getAccountsBrief(ids)).filter(b => b.status === 'active').map(b => b.id)
    );
    return [...new Set(ids)].filter(id => active.has(id));
  }

  const [store, staff] = await Promise.all([
    inAccessScope(storeId, tx =>
      tx.store.findUnique({ where: { id: storeId }, select: { ownerId: true } })
    ),
    inAccessScope(storeId, tx =>
      tx.storeStaff.findMany({
        where: { storeId },
        select: { userId: true, user: { select: { status: true } } },
        take: MAX_STAFF,
      })
    ),
  ]);
  const members = staff as unknown as Array<{ userId: string; user: { status: string } }>;
  return [
    ...new Set([
      ...(store ? [store.ownerId] : []),
      ...members.filter(s => s.user.status === 'active').map(s => s.userId),
    ]),
  ];
}
