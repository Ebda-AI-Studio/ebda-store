/**
 * COST-LIMITS-1216 (c): independent write / stock RPCs of one microtask are ONE StoreDO call; nothing else about them changes.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: {},
  withMoneyTx: () => undefined,
  withStore: () => undefined,
}));
import { coalesceCalls } from '../../apps/api/src/lib/repo-factory';
import { threwOf } from '../../apps/api/src/cf/store-do/batch-threw';

describe('coalesceCalls', () => {
  const setup = () => {
    const one = vi.fn(async (a: string) => `one:${a}`);
    const many = vi.fn(async (as: string[]) => as.map(a => ({ answer: `many:${a}` }) as const));
    return { one, many, send: coalesceCalls(one, many) };
  };

  it('independent calls of one microtask become one batch, each caller gets its own answer in call order', async () => {
    const { one, many, send } = setup();
    const out = await Promise.all([send('a'), send('b'), send('c')]);
    expect(out).toEqual(['many:a', 'many:b', 'many:c']);
    expect(many).toHaveBeenCalledTimes(1);
    expect(many.mock.calls[0]![0]).toEqual(['a', 'b', 'c']);
    expect(one).not.toHaveBeenCalled();
  });

  it('a single call is sent as it always was', async () => {
    const { one, many, send } = setup();
    expect(await send('a')).toBe('one:a');
    expect(one).toHaveBeenCalledTimes(1);
    expect(many).not.toHaveBeenCalled();
  });

  it('a call that waits for another (an await between them) is a LATER batch, never folded with it', async () => {
    const { one, many, send } = setup();
    const first = await send('a');
    const second = await send('b');
    expect([first, second]).toEqual(['one:a', 'one:b']);
    expect(many).not.toHaveBeenCalled();
    expect(one).toHaveBeenCalledTimes(2);
  });

  it('one item that threw rejects only that caller; the others keep their answers', async () => {
    const one = vi.fn();
    const many = vi.fn(async () => [{ answer: 'ok-a' }, { threw: 'boom' }, { answer: 'ok-c' }]);
    const send = coalesceCalls<string, string>(one, many);
    const out = await Promise.allSettled([send('a'), send('b'), send('c')]);
    expect(out[0]).toEqual({ status: 'fulfilled', value: 'ok-a' });
    expect(out[1]).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ message: 'boom' }),
    });
    expect(out[2]).toEqual({ status: 'fulfilled', value: 'ok-c' });
  });

  it('an item that threw keeps its error code and status across the batch (an AppError, not a bare message)', async () => {
    const many = vi.fn(async () => [
      { answer: 'ok' },
      { threw: 'no stock', code: 'INSUFFICIENT_STOCK', status: 409 },
      { threw: 'odd', code: 'SOME_CODE' },
    ]);
    const send = coalesceCalls<string, string>(vi.fn(), many);
    const out = await Promise.allSettled([send('a'), send('b'), send('c')]);
    expect(out[1]).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({
        statusCode: 409,
        code: 'INSUFFICIENT_STOCK',
        message: 'no stock',
      }),
    });
    expect(out[2]).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'SOME_CODE', message: 'odd' }),
    });
  });

  it('threwOf keeps a string code and a numeric status and drops anything else', () => {
    expect(threwOf(Object.assign(new Error('x'), { code: 'C1', status: 410 }))).toEqual({
      threw: 'x',
      code: 'C1',
      status: 410,
    });
    expect(threwOf(Object.assign(new Error('y'), { code: 5, status: '4' }))).toEqual({
      threw: 'y',
    });
    expect(threwOf('plain')).toEqual({ threw: 'plain' });
    expect(threwOf(null)).toEqual({ threw: 'null' });
  });

  it('a synchronous throw in sendOne rejects the caller (never a promise that never settles)', async () => {
    const one = vi.fn((): Promise<string> => {
      throw new Error('sync boom');
    });
    const many = vi.fn();
    const send = coalesceCalls<string, string>(one, many);
    const out = await Promise.race([
      send('a').then(
        () => 'resolved',
        (e: Error) => e.message
      ),
      new Promise(r => setTimeout(() => r('hung'), 200)),
    ]);
    expect(out).toBe('sync boom');
  });

  it('a synchronous throw in sendMany rejects every caller of the batch', async () => {
    const one = vi.fn();
    const many = vi.fn((): Promise<never> => {
      throw new Error('sync batch boom');
    });
    const send = coalesceCalls<string, string>(one, many);
    const out = await Promise.race([
      Promise.allSettled([send('a'), send('b')]),
      new Promise(r => setTimeout(() => r('hung'), 200)),
    ]);
    expect((out as PromiseSettledResult<string>[]).map(o => o.status)).toEqual([
      'rejected',
      'rejected',
    ]);
  });

  it('a failed batch rejects every caller and is NOT retried item by item (an op that ran must not run twice)', async () => {
    const one = vi.fn(async (a: string) => a);
    const many = vi.fn(async () => {
      throw new Error('rpc down');
    });
    const send = coalesceCalls<string, string>(one, many);
    const out = await Promise.allSettled([send('a'), send('b')]);
    expect(out.map(o => o.status)).toEqual(['rejected', 'rejected']);
    expect(one).not.toHaveBeenCalled();
    expect(many).toHaveBeenCalledTimes(1);
  });
});
