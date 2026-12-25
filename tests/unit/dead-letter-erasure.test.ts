/**
 * An account erasure removes that customer's failed mails and texts, in that store only; a store deletion removes the whole store's.
 * Ruling DEAD-LETTER-MATCH-1: the account half matches on the account id the entry was queued with, never on an address or a phone.
 * Driven through a list client of the shape the queues write to (lrange / lrem / lpush / llen).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { dropRecipientDeadLetters, dropStoreDeadLetters } from '@api/lib/dead-letter';

const lists = new Map<string, string[]>();
const at = (k: string) => {
  if (!lists.has(k)) lists.set(k, []);
  return lists.get(k)!;
};
const client = {
  lrange: async (k: string, start: number, stop: number) => {
    const l = at(k);
    return l.slice(start, stop === -1 ? undefined : stop + 1);
  },
  lrem: async (k: string, count: number, v: string) => {
    const l = at(k);
    const i = l.indexOf(v);
    if (i < 0) return 0;
    if (count === 0) {
      const n = l.filter(x => x === v).length;
      lists.set(
        k,
        l.filter(x => x !== v)
      );
      return n;
    }
    l.splice(i, 1);
    return 1;
  },
};
const push = (list: string, entry: object) => void at(list).push(JSON.stringify(entry));
const llen = (list: string) => at(list).length;
const who = { storeId: 's1', userId: 'u1' };

beforeEach(() => lists.clear());

describe('dropRecipientDeadLetters', () => {
  it("removes that account's mails and texts in its own store and nothing else", async () => {
    push('email:failed', { storeId: 's1', userId: 'u1', options: { to: 'a@b.co' } });
    push('email:failed', { storeId: 's1', userId: 'u1', options: { to: ['x@y.co', 'a@b.co'] } });
    push('email:failed', { storeId: 's2', userId: 'u1', options: { to: 'a@b.co' } });
    push('email:failed', { storeId: 's1', userId: 'u2', options: { to: 'a@b.co' } });
    push('sms:failed', { storeId: 's1', userId: 'u1', recipientPhone: '+201001234567' });
    at('sms:failed').push('not json');

    expect(await dropRecipientDeadLetters(client, who)).toBe(3);
    expect(llen('email:failed')).toBe(2);
    expect(llen('sms:failed')).toBe(1);
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
  });

  it('leaves an entry that carries no account id, even when the address and the phone are the same', async () => {
    push('email:failed', { storeId: 's1', options: { to: 'a@b.co' } });
    push('sms:failed', { storeId: 's1', recipientPhone: '+201001234567' });
    expect(await dropRecipientDeadLetters(client, who)).toBe(0);
    expect(llen('email:failed')).toBe(1);
    expect(llen('sms:failed')).toBe(1);
  });
});

describe('dropStoreDeadLetters', () => {
  it("removes a deleted store's mails and texts, and keeps other stores, platform mail and unreadable entries", async () => {
    for (const list of ['email:failed', 'sms:failed'])
      for (const storeId of ['s1', 's2', 's1', null]) push(list, { storeId });
    at('email:failed').push('not json');

    expect(await dropStoreDeadLetters(client, 's1')).toBe(4);
    expect(llen('email:failed')).toBe(3);
    expect(llen('sms:failed')).toBe(2);
    expect(await dropStoreDeadLetters(client, 's1')).toBe(0);
  });
});
