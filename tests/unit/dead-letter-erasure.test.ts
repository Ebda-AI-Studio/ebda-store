/**
 * An account erasure removes only the failed mails that are certainly that customer's. Runs the real helper on the real
 * AuthState command engine, which gained LREM for it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthStateStore } from '@api/cf/auth-state-core';
import { dropRecipientDeadLetters } from '@api/lib/dead-letter';
import { createSqlite } from '../helpers/sqlite-sql';

let store: AuthStateStore;
const run = <T>(...op: unknown[]) => store.run(op as never, 1_000) as T;
const client = {
  lrange: async (k: string, start: number, stop: number) => run<string[]>('lrange', k, start, stop),
  lrem: async (k: string, count: 0, v: string) => run<number>('lrem', k, v, count),
};
const push = (list: string, entry: object) => run('lpush', list, JSON.stringify(entry));
const who = { storeId: 's1', verifiedEmail: 'A@b.co' };

beforeEach(() => {
  store = new AuthStateStore(createSqlite());
});

describe('dropRecipientDeadLetters', () => {
  it('removes a mail addressed only to the verified address, in that store', async () => {
    push('email:failed', { storeId: 's1', options: { to: 'a@b.co' } });
    push('email:failed', { storeId: 's1', options: { to: ['a@b.co'] } });
    expect(await dropRecipientDeadLetters(client, who)).toBe(2);
    expect(run('llen', 'email:failed')).toBe(0);
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
  });

  it.each([
    [
      'a mail shared with another recipient',
      { storeId: 's1', options: { to: ['x@y.co', 'a@b.co'] } },
    ],
    ['a mail copied to someone else', { storeId: 's1', options: { to: 'a@b.co', cc: 'x@y.co' } }],
    ["another store's mail", { storeId: 's2', options: { to: 'a@b.co' } }],
    ["another person's mail", { storeId: 's1', options: { to: 'x@y.co' } }],
    ['a mail with no recipient', { storeId: 's1', options: {} }],
  ])('keeps %s', async (_name, entry) => {
    push('email:failed', entry);
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
    expect(run('llen', 'email:failed')).toBe(1);
  });

  it('keeps every failed text: a phone number does not prove whose it is', async () => {
    push('sms:failed', { storeId: 's1', recipientPhone: '+201001234567' });
    run('lpush', 'email:failed', 'not json');
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
    expect(run('llen', 'sms:failed')).toBe(1);
    expect(run('llen', 'email:failed')).toBe(1);
  });

  it('removes nothing without a verified address', async () => {
    push('email:failed', { storeId: 's1', options: { to: 'a@b.co' } });
    expect(await dropRecipientDeadLetters(client, { storeId: 's1', verifiedEmail: null })).toBe(0);
    expect(run('llen', 'email:failed')).toBe(1);
  });
});
