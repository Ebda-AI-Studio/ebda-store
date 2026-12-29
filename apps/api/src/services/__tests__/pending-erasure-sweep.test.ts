import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
import {
  sweepPendingErasures,
  requireDoAccountRoute,
  PENDING_ERASURE_ALERT_AFTER,
  PENDING_ERASURE_PAGE,
} from '../pending-erasure-sweep';

const mk = (o: Partial<Parameters<typeof sweepPendingErasures>[0]> = {}) => ({
  storeIds: async () => ['s1'],
  list: async () => [{ userId: 'u1', tries: 0, status: 'inactive' }],
  count: async () => 0,
  lock: vi.fn(async () => undefined),
  erase: vi.fn(async () => undefined),
  note: vi.fn(async (_s: string, _u: string, ok: boolean) => ({ tries: ok ? 0 : 1 })),
  alert: vi.fn(async () => ({}) as never),
  ...o,
});

describe('sweepPendingErasures', () => {
  it('retries the erasure and clears the retry row on success', async () => {
    const d = mk();
    expect(await sweepPendingErasures(d)).toEqual({ found: 1, erased: 1, failed: 0, alerted: 0 });
    expect(d.erase).toHaveBeenCalledWith('s1', 'u1');
    expect(d.note).toHaveBeenCalledWith('s1', 'u1', true);
    expect(d.alert).not.toHaveBeenCalled();
  });
  it('counts a failed try without alerting before the threshold', async () => {
    const d = mk({ erase: vi.fn(async () => Promise.reject(new Error('x'))) });
    expect(await sweepPendingErasures(d)).toMatchObject({ failed: 1, alerted: 0 });
    expect(d.alert).not.toHaveBeenCalled();
  });
  it('pages a P1 with ids only from the Nth failed sweep', async () => {
    const d = mk({
      erase: vi.fn(async () => Promise.reject(new Error('x'))),
      note: vi.fn(async () => ({ tries: PENDING_ERASURE_ALERT_AFTER })),
    });
    expect(await sweepPendingErasures(d)).toMatchObject({ failed: 1, alerted: 1 });
    const a = (d.alert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect([a.level, a.context]).toEqual([
      'p1',
      { storeId: 's1', userId: 'u1', tries: PENDING_ERASURE_ALERT_AFTER },
    ]);
  });
  it('one failing user or store never stops the rest', async () => {
    const d = mk({
      storeIds: async () => ['bad', 's1'],
      list: vi.fn(async (s: string) => {
        if (s === 'bad') throw new Error('down');
        return [
          { userId: 'u1', tries: 0, status: 'inactive' },
          { userId: 'u2', tries: 0, status: 'inactive' },
        ];
      }),
      erase: vi.fn(async (_s: string, u: string) => {
        if (u === 'u1') throw new Error('x');
      }),
    });
    expect(await sweepPendingErasures(d)).toMatchObject({ found: 2, erased: 1, failed: 1 });
  });
  it('a locked account is erased without a lock call', async () => {
    const d = mk();
    await sweepPendingErasures(d);
    expect(d.lock).not.toHaveBeenCalled();
  });
  it('a still-active account is locked BEFORE the erase replays', async () => {
    const order: string[] = [];
    const d = mk({
      list: async () => [{ userId: 'u1', tries: 0, status: 'active' }],
      lock: vi.fn(async () => void order.push('lock')),
      erase: vi.fn(async () => void order.push('erase')),
    });
    expect(await sweepPendingErasures(d)).toMatchObject({ erased: 1, failed: 0 });
    expect(order).toEqual(['lock', 'erase']);
  });
  it('a lock that fails means the account is NOT erased, a try is counted', async () => {
    const d = mk({
      list: async () => [{ userId: 'u1', tries: 0, status: 'active' }],
      lock: vi.fn(async () => Promise.reject(new Error('do down'))),
    });
    expect(await sweepPendingErasures(d)).toMatchObject({ erased: 0, failed: 1 });
    expect(d.erase).not.toHaveBeenCalled();
    expect(d.note).toHaveBeenCalledWith('s1', 'u1', false);
  });
  it('an account with a new open order/return is refused: P1 on the FIRST try, no erase success, no retry-row clear', async () => {
    const refusal = Object.assign(new Error('open order'), { code: 'ACCOUNT_HAS_OPEN_ORDERS' });
    const d = mk({ erase: vi.fn(async () => Promise.reject(refusal)) });
    expect(await sweepPendingErasures(d)).toMatchObject({ erased: 0, failed: 1, alerted: 1 });
    expect(d.note).toHaveBeenCalledTimes(1);
    expect(d.note).toHaveBeenCalledWith('s1', 'u1', false);
    const a = (d.alert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(a.level).toBe('p1');
    expect(a.title).toMatch(/refused/);
    expect(JSON.stringify(a)).not.toMatch(/@/);
  });
  it('a throw from the success note is NOT an erase failure (no try, no P1)', async () => {
    const d = mk({
      note: vi.fn(async (_s: string, _u: string, ok: boolean) => {
        if (ok) throw new Error('note down');
        return { tries: PENDING_ERASURE_ALERT_AFTER };
      }),
    });
    expect(await sweepPendingErasures(d)).toEqual({ found: 1, erased: 1, failed: 0, alerted: 0 });
    expect(d.note).toHaveBeenCalledTimes(1);
    expect(d.note).not.toHaveBeenCalledWith('s1', 'u1', false);
    expect(d.alert).not.toHaveBeenCalled();
  });
  it('a failed retry-row write keeps the row the tries it was listed with, and the run goes on', async () => {
    const d = mk({
      list: async () => [
        { userId: 'u1', tries: PENDING_ERASURE_ALERT_AFTER, status: 'inactive' },
        { userId: 'u2', tries: 0, status: 'inactive' },
      ],
      erase: vi.fn(async (_s: string, u: string) => {
        if (u === 'u1') throw new Error('erase failed');
        return undefined;
      }),
      note: vi.fn(async () => Promise.reject(new Error('note down'))),
    });
    // the bookkeeping write fails for u1: the sweep must neither throw nor lose the count it read
    const out = await sweepPendingErasures(d);
    expect(out).toEqual({ found: 2, erased: 1, failed: 1, alerted: 1 });
    const a = (d.alert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(a.level).toBe('p1');
    expect(a.context).toEqual({ storeId: 's1', userId: 'u1', tries: PENDING_ERASURE_ALERT_AFTER });
  });
  const onePastThePage = () => {
    const waiting = Array.from({ length: PENDING_ERASURE_PAGE + 1 }, (_, i) => `u${i}`);
    const d = mk({
      count: async () => waiting.length,
      list: async () =>
        waiting
          .slice(0, PENDING_ERASURE_PAGE)
          .map(userId => ({ userId, tries: 0, status: 'inactive' })),
      erase: vi.fn(async (_s: string, u: string) => void waiting.splice(waiting.indexOf(u), 1)),
    });
    return { d, waiting };
  };
  it('one account more than a page: one page as always, and the rest is reported as a number', async () => {
    const { d, waiting } = onePastThePage();
    expect(await sweepPendingErasures(d)).toMatchObject({
      erased: PENDING_ERASURE_PAGE,
      waiting: 1,
    });
    expect(waiting).toEqual([`u${PENDING_ERASURE_PAGE}`]);
    expect(d.alert).toHaveBeenCalledTimes(1);
    const a = (d.alert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect([a.level, a.context]).toEqual(['info', { waiting: 1 }]);
  });
  it('a rest that cannot be counted is not reported as finished', async () => {
    const { d } = onePastThePage();
    d.count = async () => Promise.reject(new Error('down'));
    expect(await sweepPendingErasures(d)).toMatchObject({ unfinishedStores: 1 });
  });
  it('a suspended account is already locked: no lock write (the suspension is kept), erased', async () => {
    const d = mk({ list: async () => [{ userId: 'u1', tries: 0, status: 'suspended' }] });
    expect(await sweepPendingErasures(d)).toMatchObject({ erased: 1, failed: 0 });
    expect(d.lock).not.toHaveBeenCalled();
  });
});

describe('a store the sweep cannot read is unfinished, never "nothing waiting"', () => {
  it('a route that is not on a Durable Object is refused by name', () => {
    expect(() => requireDoAccountRoute({ kind: 'postgres' }, 'pendingErasures')).toThrow(
      /not on a Durable Object/
    );
    expect(() => requireDoAccountRoute({ kind: 'do' }, 'pendingErasures')).not.toThrow();
  });

  it('a store whose list throws is counted in unfinishedStores', async () => {
    const out = await sweepPendingErasures({
      storeIds: async () => ['s1'],
      list: async () => {
        requireDoAccountRoute({ kind: 'postgres' }, 'pendingErasures');
        return [];
      },
      count: async () => 0,
      lock: async () => undefined,
      erase: async () => undefined,
      note: async () => ({ tries: 0 }),
      // the sweep's alert port returns the alert outcome, not undefined: `async () => undefined` fails typecheck (TS2322)
      alert: async () => ({}) as never,
    });
    expect(out.unfinishedStores).toBe(1);
    expect(out.waiting).toBeUndefined();
  });
});
