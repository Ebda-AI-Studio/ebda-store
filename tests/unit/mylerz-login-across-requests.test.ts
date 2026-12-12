import { afterEach, describe, expect, it, vi } from 'vitest';
import { MylerzCarrier } from '@api/services/carriers/mylerz.carrier';
import { runWithRequestMemo } from '../../apps/api/src/lib/request-memo';
import { json } from '../stubs/stub-common';

// EBDA-API-2H: two requests that need the same merchant's token at once log in ONCE, and the second never awaits a promise
// the first request made (it waits for the settled token instead). Node has no request-bound promises, so the first case
// passes on the old shared Map too: it pins the one-login behaviour. The regression guards are the later cases: a request
// that never sees the other request's promise must log in itself when that login fails, callers in one request must share
// one login without polling, and a login left behind by a cancelled request must not cost a full wait again.
describe('Mylerz login across requests', () => {
  const carrierWith = (onToken: () => Promise<void>) => {
    let logins = 0;
    const carrier = new MylerzCarrier({
      baseUrl: 'http://login.stub',
      fetchImpl: async u => {
        if (u.endsWith('/token')) {
          logins++;
          await onToken();
          return json(200, { access_token: `t${logins}`, expires_in: 99999 });
        }
        return json(200, { Value: [{ Name: 'W' }], IsErrorState: false });
      },
    });
    return { carrier, logins: () => logins };
  };
  const creds = { username: 'alice', password: 'pw-a', warehouseName: 'W' };
  const settledSoon = async (p: Promise<unknown>) => {
    let done = false;
    void p.then(
      () => (done = true),
      () => (done = true)
    );
    // microtasks only: a caller that polls needs a 50 ms timer and is not done here
    for (let i = 0; i < 50; i++) await Promise.resolve();
    return done;
  };

  afterEach(() => vi.restoreAllMocks());

  it('a second request waits for the first login and reuses its token', async () => {
    const { carrier, logins } = carrierWith(() => new Promise(r => setTimeout(r, 30)));
    await Promise.all([
      runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} })),
      runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} })),
    ]);
    expect(logins()).toBe(1);
  });

  it('logs in itself when the other login fails', async () => {
    let first = true;
    const { carrier, logins } = carrierWith(async () => {
      await new Promise(r => setTimeout(r, 20));
      if (first) {
        first = false;
        throw new Error('network down');
      }
    });
    const results = await Promise.allSettled([
      runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} })),
      runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} })),
    ]);
    expect(logins()).toBe(2);
    expect(results.some(r => r.status === 'fulfilled')).toBe(true);
  });

  it('callers in one request share one login and do not poll for it', async () => {
    let release!: () => void;
    const { carrier, logins } = carrierWith(() => new Promise<void>(r => (release = r)));
    const both = runWithRequestMemo(() =>
      Promise.all([
        carrier.testConnection(creds, { settings: {} }),
        carrier.testConnection(creds, { settings: {} }),
      ])
    );
    await new Promise(r => setTimeout(r, 10));
    release();
    expect(await settledSoon(both)).toBe(true);
    expect(logins()).toBe(1);
  });

  it('a login left behind by a cancelled request costs only what is left of its wait', async () => {
    let call = 0;
    const { carrier, logins } = carrierWith(async () => {
      // the first request's login never answers: its request was cancelled and its finally never runs
      if (++call === 1) await new Promise(() => {});
    });
    void runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} }));
    await new Promise(r => setTimeout(r, 10));

    // 9.9 s later by the clock, another request needs the token
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 9_900);
    const t0 = realNow();
    await runWithRequestMemo(() => carrier.testConnection(creds, { settings: {} }));
    expect(realNow() - t0).toBeLessThan(1_000);
    expect(logins()).toBe(2);
  }, 3_000);
});
