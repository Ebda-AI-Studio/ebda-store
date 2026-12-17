/**
 * The DO client's lazy query is a thenable. Without `catch` / `finally`, `db.model.findFirst(...).catch(...)` threw "catch is not a
 * function": the order timeline answered 500, and the clean-up after a failed opening-stock / variant / catalog write never ran
 * (the TypeError replaced the original error). It must behave like a Promise for both.
 */
import { describe, expect, it, vi } from 'vitest';
import { createDoClient } from '../../packages/repo/src/rpc/client';
import { encodeRpc } from '../../packages/repo/src/rpc/codec';

const ok = (v: unknown) => ({ ok: true as const, json: encodeRpc([v]) });
const refused = { ok: false as const, code: 'NOPE', status: 400 };

describe('DO client Pending', () => {
  it('catch resolves a failed read to the handler value, and is lazy until used', async () => {
    const send = vi.fn(async () => refused);
    const db = createDoClient(send as never);
    const q = db.shipment.findFirst({ where: { id: 'x' } });
    expect(send).not.toHaveBeenCalled();
    expect(await q.catch(() => null)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('catch passes a successful value through untouched', async () => {
    const db = createDoClient((async () => ok({ id: 's1' })) as never);
    expect(await db.shipment.findFirst({}).catch(() => null)).toEqual({ id: 's1' });
  });

  it('finally runs on success and on failure, and keeps the outcome', async () => {
    const done = vi.fn();
    const good = createDoClient((async () => ok(1)) as never);
    expect(await good.shipment.findFirst({}).finally(done)).toBe(1);
    expect(done).toHaveBeenCalledTimes(1);
    const bad = createDoClient((async () => refused) as never);
    await expect(bad.shipment.findFirst({}).finally(done)).rejects.toBeDefined();
    expect(done).toHaveBeenCalledTimes(2);
  });

  it('a write with a swallowed failure (the compensation pattern) does not throw', async () => {
    const mutate = vi.fn(async () => refused);
    const db = createDoClient((async () => ok(null)) as never, mutate as never);
    await expect(
      db.product.delete({ where: { id: 'p1' } }).catch(() => undefined)
    ).resolves.toBeUndefined();
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
