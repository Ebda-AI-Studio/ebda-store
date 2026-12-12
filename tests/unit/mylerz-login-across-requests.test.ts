import { describe, expect, it } from 'vitest';
import { MylerzCarrier } from '@api/services/carriers/mylerz.carrier';
import { runWithRequestMemo } from '../../apps/api/src/lib/request-memo';
import { json } from '../stubs/stub-common';

// EBDA-API-2H: two requests that need the same merchant's token at once log in ONCE, and the second never awaits a promise
// the first request made (it waits for the settled token instead).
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
});
