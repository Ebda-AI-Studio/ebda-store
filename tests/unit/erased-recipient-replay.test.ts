/**
 * A failed mail to an erased shopper stays on the failed list and is never queued again. Runs the real replay loop on the real
 * AuthState command engine.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthStateStore } from '@api/cf/auth-state-core';
import { isToErasedRecipient, markErasedRecipient, replayDeadLetters } from '@api/lib/dead-letter';
import { createSqlite } from '../helpers/sqlite-sql';

let store: AuthStateStore;
const run = <T>(...op: unknown[]) => store.run(op as never, 1_000) as T;
const marks = new Map<string, string>();
const markClient = {
  set: async (k: string, v: string) => void marks.set(k, v),
  get: async (k: string) => marks.get(k) ?? null,
};
const client = {
  lpush: async (k: string, v: string) => run('lpush', k, v),
  rpop: async (k: string) => run<string | null>('rpop', k),
  llen: async (k: string) => run<number>('llen', k),
  ltrim: async (k: string, a: number, b: number) => run('ltrim', k, a, b),
  expire: async (k: string, s: number) => run('expire', k, s),
};
type Mail = {
  storeId: string;
  attempts: number;
  error?: string;
  createdAt?: string;
  options: { to: string };
};
const ERASED_AT = Date.UTC(2026, 0, 2);
const BEFORE = new Date(Date.UTC(2026, 0, 1)).toISOString();
const AFTER = new Date(Date.UTC(2026, 0, 3)).toISOString();
const isMail = (v: unknown): v is Mail => !!v;
const replay = (get = markClient.get) =>
  replayDeadLetters<Mail>(
    client,
    { failed: 'f', corrupt: 'c', queue: 'q' },
    isMail,
    { error: () => undefined },
    e => isToErasedRecipient({ get }, e.storeId, e.options, e.createdAt)
  );
const push = (storeId: string, to: string, createdAt: string | undefined = BEFORE) =>
  run('lpush', 'f', JSON.stringify({ storeId, attempts: 3, createdAt, options: { to } }));

beforeEach(() => {
  store = new AuthStateStore(createSqlite());
  marks.clear();
});

describe('replay of failed mails after an erasure', () => {
  it('keeps the mail to the erased shopper and sends the others', async () => {
    await markErasedRecipient(markClient, 's1', 'A@b.co', ERASED_AT);
    push('s1', 'Name <a@b.co>');
    push('s2', 'a@b.co');
    push('s1', 'x@y.co');
    expect(await replay()).toMatchObject({ retried: 2, kept: 1, lost: 0 });
    expect(run('llen', 'f')).toBe(1);
    expect([...marks.keys()].join()).not.toContain('a@b.co');
  });

  it('sends a mail created after the erasure, and keeps one with no creation time', async () => {
    await markErasedRecipient(markClient, 's1', 'a@b.co', ERASED_AT);
    push('s1', 'a@b.co', AFTER);
    push('s1', 'a@b.co', 'not a date');
    expect(await replay()).toMatchObject({ retried: 1, kept: 1 });
  });

  it('sends nothing when the mark cannot be read', async () => {
    push('s1', 'x@y.co');
    const out = await replay(async () => {
      throw new Error('store down');
    });
    expect(out).toMatchObject({ retried: 0, kept: 1 });
    expect(run('llen', 'f')).toBe(1);
  });
});
