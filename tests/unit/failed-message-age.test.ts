/**
 * Failed mails and SMS past the 30 day limit: counted every day, removed only with FAILED_MESSAGE_EXPIRY_APPLY=true. Runs on the real
 * AuthState engine, the store these lists live in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthStateStore } from '@api/cf/auth-state-core';
import { createSqlite } from '../helpers/sqlite-sql';
import {
  FAILED_MESSAGE_MAX_AGE_MS,
  failedMessageExpiryOn,
  sweepFailedMessages,
} from '@api/lib/failed-message-age';

const NOW = Date.UTC(2026, 11, 22);
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

let store: AuthStateStore;
const client = {
  lrange: async (k: string, a: number, b: number) =>
    store.run(['lrange', k, a, b], NOW) as string[],
  lrem: async (k: string, _count: 1, v: string) => store.run(['lrem', k, v], NOW) as number,
  pttl: async (k: string) => store.run(['pttl', k], NOW) as number,
  expire: async (k: string, s: number) => store.run(['expire', k, s * 1000], NOW) as number,
};
const NONE = { read: 0, expired: 0, undated: 0, removed: 0 };
const push = (key: string, v: unknown) =>
  store.run(['lpush', key, typeof v === 'string' ? v : JSON.stringify(v)], NOW);
const ids = (key: string) =>
  (store.run(['lrange', key, 0, -1], NOW) as string[]).map(r => {
    try {
      return (JSON.parse(r) as { id: string }).id;
    } catch {
      return r;
    }
  });

beforeEach(() => {
  store = new AuthStateStore(createSqlite());
});
afterEach(() => vi.unstubAllEnvs());

describe('failed messages past their age limit', () => {
  const seed = () => {
    push('email:failed', { id: 'old', createdAt: ago(40) });
    push('email:failed', { id: 'tried-again', createdAt: ago(40), lastAttempt: ago(3) });
    push('email:failed', { id: 'new', createdAt: ago(1) });
    push('email:failed', { id: 'no-date' });
    push('email:failed', '{broken');
    // a replay that could not finish puts an old entry back at the head, so the place in the list says nothing
    push('email:failed', { id: 'old-at-head', createdAt: ago(90), lastAttempt: ago(31) });
    push('sms:failed', { id: 'sms-old', createdAt: ago(31) });
  };
  const EMAIL = ['old-at-head', '{broken', 'no-date', 'new', 'tried-again', 'old'];

  it('switched off: counts by last attempt and removes nothing', async () => {
    seed();
    expect(await sweepFailedMessages(client, NOW, false)).toEqual({
      email: { read: 6, expired: 2, undated: 2, removed: 0 },
      sms: { read: 1, expired: 1, undated: 0, removed: 0 },
      emailUnreadable: NONE,
      smsUnreadable: NONE,
    });
    expect(ids('email:failed')).toEqual(EMAIL);
    expect(ids('sms:failed')).toEqual(['sms-old']);
  });

  it('switched on: removes exactly the counted entries, keeps the order of the rest', async () => {
    seed();
    const r = await sweepFailedMessages(client, NOW, true);
    expect(r.email).toEqual({ read: 6, expired: 2, undated: 2, removed: 2 });
    expect(r.sms.removed).toBe(1);
    expect(ids('email:failed')).toEqual(['{broken', 'no-date', 'new', 'tried-again']);
    expect(ids('sms:failed')).toEqual([]);
  });

  it('an entry exactly at the limit stays', async () => {
    push('sms:failed', {
      id: 'edge',
      createdAt: new Date(NOW - FAILED_MESSAGE_MAX_AGE_MS).toISOString(),
    });
    expect((await sweepFailedMessages(client, NOW, true)).sms.expired).toBe(0);
  });

  it('reads past one page, also while it removes', async () => {
    for (let i = 0; i < 130; i++)
      push('email:failed', { id: `m${i}`, createdAt: ago(i % 2 ? 40 : 1) });
    const r = await sweepFailedMessages(client, NOW, true);
    expect(r.email).toEqual({ read: 130, expired: 65, undated: 0, removed: 65 });
    expect(ids('email:failed')).toHaveLength(65);
  });

  describe('lists of unreadable entries', () => {
    const MAIL = 'email:failed:corrupt';
    const SMS = 'sms:failed:corrupt';
    /** `parkCorrupt` as it ran `days` ago: the entry, then the 30 days of the list */
    const park = (key: string, v: string, days: number) => {
      const at = NOW - days * DAY;
      store.run(['lpush', key, v], at);
      store.run(['expire', key, 30 * DAY], at);
    };

    it('switched off: counts a list past its date and one without a date, and removes nothing', async () => {
      park(MAIL, '{a', 45);
      park(MAIL, '{b', 31);
      push(SMS, '{old-without-date');
      const r = await sweepFailedMessages(client, NOW, false);
      expect(r.emailUnreadable).toEqual({ read: 2, expired: 2, undated: 0, removed: 0 });
      expect(r.smsUnreadable).toEqual({ read: 1, expired: 0, undated: 1, removed: 0 });
      store.purge(NOW);
      expect(ids(MAIL)).toEqual(['{b', '{a']);
      expect(ids(SMS)).toEqual(['{old-without-date']);
      expect(await client.pttl(SMS)).toBe(-1); // counting does not start the 30 days either
    });

    it('switched on: removes the list past its date; one without a date gets 30 days from now', async () => {
      park(MAIL, '{a', 31);
      push(SMS, '{old-without-date');
      const r = await sweepFailedMessages(client, NOW, true);
      expect(r.emailUnreadable).toEqual({ read: 1, expired: 1, undated: 0, removed: 1 });
      expect(r.smsUnreadable.removed).toBe(0);
      expect(ids(MAIL)).toEqual([]);
      expect(ids(SMS)).toEqual(['{old-without-date']);
      expect(await client.pttl(SMS)).toBe(30 * DAY);
    });

    it('a new entry whose EXPIRE never ran is not removed with the old ones', async () => {
      park(MAIL, '{a', 45);
      push(MAIL, '{new');
      const r = await sweepFailedMessages(client, NOW, true);
      expect(r.emailUnreadable).toEqual({ read: 2, expired: 0, undated: 2, removed: 0 });
      expect(ids(MAIL)).toEqual(['{new', '{a']);
      expect(await client.pttl(MAIL)).toBe(30 * DAY);
    });

    it('a new entry renews the date of the whole list, so nothing is removed', async () => {
      park(MAIL, '{a', 45);
      park(MAIL, '{b', 1);
      const r = await sweepFailedMessages(client, NOW, true);
      expect(r.emailUnreadable).toEqual({ read: 2, expired: 0, undated: 0, removed: 0 });
      expect(ids(MAIL)).toEqual(['{b', '{a']);
    });
  });

  it('is off unless the setting is exactly true', () => {
    for (const v of ['', '1', 'TRUE', 'yes']) {
      vi.stubEnv('FAILED_MESSAGE_EXPIRY_APPLY', v);
      expect(failedMessageExpiryOn()).toBe(false);
    }
    vi.stubEnv('FAILED_MESSAGE_EXPIRY_APPLY', 'true');
    expect(failedMessageExpiryOn()).toBe(true);
  });
});
