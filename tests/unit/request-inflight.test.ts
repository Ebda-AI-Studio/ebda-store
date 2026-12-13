import { describe, expect, it } from 'vitest';
import { requestInflight, runWithRequestMemo } from '../../apps/api/src/lib/request-memo';

// EBDA-API-2H: on the Worker a promise belongs to the request that made it, so an in-flight load is shared
// only between callers of the same request and dropped once it settles.
describe('requestInflight', () => {
  it('shares one in-flight load between callers of the same request', async () => {
    let calls = 0;
    const load = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 5));
      return calls;
    };
    const [a, b] = await runWithRequestMemo(() =>
      Promise.all([requestInflight('k', load), requestInflight('k', load)])
    );
    expect([a, b, calls]).toEqual([1, 1, 1]);
  });

  it('never hands one request the promise another request made', async () => {
    let calls = 0;
    const load = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 5));
      return calls;
    };
    await Promise.all([
      runWithRequestMemo(() => requestInflight('k', load)),
      runWithRequestMemo(() => requestInflight('k', load)),
    ]);
    expect(calls).toBe(2);
  });

  it('loads again after the first load settles, in the same request', async () => {
    let calls = 0;
    const load = async () => ++calls;
    await runWithRequestMemo(async () => {
      expect(await requestInflight('k', load)).toBe(1);
      expect(await requestInflight('k', load)).toBe(2);
    });
  });

  it('drops a failed load so the next call retries', async () => {
    let calls = 0;
    await runWithRequestMemo(async () => {
      await expect(
        requestInflight('k', async () => {
          calls++;
          throw new Error('boom');
        })
      ).rejects.toThrow('boom');
      expect(await requestInflight('k', async () => ++calls)).toBe(2);
    });
  });

  it('just runs the load outside a request', async () => {
    let calls = 0;
    const load = async () => ++calls;
    await Promise.all([requestInflight('k', load), requestInflight('k', load)]);
    expect(calls).toBe(2);
  });
});
