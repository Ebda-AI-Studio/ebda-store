/**
 * An account erasure removes that customer's failed mails and texts, in that store only. Runs the real helper on the real
 * AuthState command engine, which gained LREM for it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthStateStore } from '@api/cf/auth-state-core';
import { dropRecipientDeadLetters, dropStoreDeadLetters } from '@api/lib/dead-letter';
import { createSqlite } from '../helpers/sqlite-sql';

let store: AuthStateStore;
const run = <T>(...op: unknown[]) => store.run(op as never, 1_000) as T;
const client = {
  lrange: async (k: string, start: number, stop: number) => run<string[]>('lrange', k, start, stop),
  lrem: async (k: string, count: 0, v: string) => run<number>('lrem', k, v, count),
};
const push = (list: string, entry: object) => run('lpush', list, JSON.stringify(entry));
const who = { storeId: 's1', userId: 'u1' };

beforeEach(() => {
  store = new AuthStateStore(createSqlite());
});

describe('dropRecipientDeadLetters', () => {
  it("removes that account's mails and texts in its own store and nothing else", async () => {
    push('email:failed', { storeId: 's1', userId: 'u1', options: { to: 'a@b.co' } });
    push('email:failed', { storeId: 's1', userId: 'u1', options: { to: ['x@y.co', 'a@b.co'] } });
    push('email:failed', { storeId: 's2', userId: 'u1', options: { to: 'a@b.co' } });
    push('email:failed', { storeId: 's1', userId: 'u2', options: { to: 'a@b.co' } });
    push('sms:failed', { storeId: 's1', userId: 'u1', recipientPhone: '+201001234567' });
    run('lpush', 'sms:failed', 'not json');

    expect(await dropRecipientDeadLetters(client, who)).toBe(3);
    expect(run('llen', 'email:failed')).toBe(2);
    expect(run('llen', 'sms:failed')).toBe(1);
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
  });

  it('leaves an entry that carries no account id, even when the address and the phone are the same', async () => {
    push('email:failed', { storeId: 's1', options: { to: 'a@b.co' } });
    push('sms:failed', { storeId: 's1', recipientPhone: '+201001234567' });
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
    expect(run('llen', 'email:failed')).toBe(1);
    expect(run('llen', 'sms:failed')).toBe(1);
  });
});

describe('dropStoreDeadLetters', () => {
  it("removes a deleted store's mails and texts, and keeps other stores, platform mail and unreadable entries", async () => {
    for (const list of ['email:failed', 'sms:failed'])
      for (const storeId of ['s1', 's2', 's1', null]) push(list, { storeId });
    run('lpush', 'email:failed', 'not json');

    expect(await dropStoreDeadLetters(client, 's1')).toBe(4);
    expect(run('llen', 'email:failed')).toBe(3);
    expect(run('llen', 'sms:failed')).toBe(2);
    expect(await dropStoreDeadLetters(client, 's1')).toBe(0);
  });
});
