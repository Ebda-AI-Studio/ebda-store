/**
 * Ruling DEAD-LETTER-MATCH-1: an erased shopper's failed mails and texts are found by the account id the entry was queued with, never by
 * an address or a phone. An entry that carries no account id is left alone - it waits for the failed-message age sweep, which removes
 * by age and not by who a message was to - so an unproven match can never delete someone else's message.
 */
import { describe, it, expect, vi } from 'vitest';
import { dropRecipientDeadLetters } from '@api/lib/dead-letter';

function client(entries: Record<string, unknown>[]) {
  const lists = new Map<string, string[]>([
    ['email:failed', []],
    ['sms:failed', []],
  ]);
  for (const e of entries) lists.get(e.list as string)!.push(JSON.stringify(e.entry));
  return {
    lrange: vi.fn(async (key: string) => lists.get(key) ?? []),
    lrem: vi.fn(async (key: string, _count: number, value: string) => {
      const l = lists.get(key) ?? [];
      const i = l.indexOf(value);
      if (i >= 0) l.splice(i, 1);
      return i >= 0 ? 1 : 0;
    }),
    left: (key: string) => lists.get(key) ?? [],
  };
}

describe('dropRecipientDeadLetters', () => {
  it('removes the account id it was given, in its own store, and nothing else', async () => {
    const c = client([
      { list: 'email:failed', entry: { storeId: 's1', userId: 'u1', options: { to: 'a@b.co' } } },
      {
        list: 'sms:failed',
        entry: { storeId: 's1', userId: 'u1', recipientPhone: '+201000000000' },
      },
      {
        list: 'sms:failed',
        entry: { storeId: 's2', userId: 'u1', recipientPhone: '+201000000000' },
      },
      { list: 'email:failed', entry: { storeId: 's1', userId: 'u2', options: { to: 'a@b.co' } } },
    ]);
    expect(await dropRecipientDeadLetters(c, { storeId: 's1', userId: 'u1' })).toBe(2);
    expect(c.left('email:failed')).toHaveLength(1);
    expect(c.left('sms:failed')).toHaveLength(1);
  });

  it('leaves an entry that carries no account id, even when the address and the phone match exactly', async () => {
    const c = client([
      {
        list: 'email:failed',
        entry: { storeId: 's1', options: { to: 'a@b.co' } },
      },
      { list: 'sms:failed', entry: { storeId: 's1', recipientPhone: '+201000000000' } },
    ]);
    expect(await dropRecipientDeadLetters(c, { storeId: 's1', userId: 'u1' })).toBe(0);
    expect(c.left('email:failed')).toHaveLength(1);
    expect(c.left('sms:failed')).toHaveLength(1);
  });

  it('an unreadable entry is skipped, not dropped', async () => {
    const c = client([]);
    c.lrange.mockImplementation(async (key: string) =>
      key === 'email:failed' ? ['not json', JSON.stringify({ storeId: 's1', userId: 'u1' })] : []
    );
    expect(await dropRecipientDeadLetters(c, { storeId: 's1', userId: 'u1' })).toBe(1);
  });
});
