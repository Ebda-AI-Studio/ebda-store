// Ruling BACKUP-WATCH-1: real Worker, real R2 (Miniflare) and the real Durable Object; only Telegram is replaced.
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { runBackupWatch, type BackupReader } from '../src/backup-watch';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-08T04:00:00Z');
const bucket = env.DB_BACKUPS as unknown as R2Bucket;
const stub = () => env.STATUS_STORE.get(env.STATUS_STORE.idFromName('global'));

let sent: string[] = [];
let telegramUp = true;
const send = async (_url: string, init: RequestInit) => {
  if (!telegramUp) return new Response('down', { status: 502 });
  sent.push(String((JSON.parse(String(init.body)) as { text: string }).text));
  return new Response('{"ok":true}');
};
const round = (now: number, reader: BackupReader = bucket) =>
  runBackupWatch(
    { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_ALERT_CHAT_ID: '42', DB_BACKUPS: reader },
    stub(),
    { now, send }
  );
/** The five-minute ticks of the cron over a span, as production fires them. */
async function ticks(from: number, hours: number, reader?: BackupReader) {
  for (let t = from; t <= from + hours * HOUR; t += 5 * MIN) await round(t, reader);
}

const NAMES = ['d1-ebda-platform', 'd1-ebda-identity', 'do-s1'];
async function putSet(takenAt: number, names = NAMES) {
  const day = new Date(takenAt).toISOString().slice(0, 10);
  const artifacts: Record<string, { key: string; encBytes: number }> = {};
  for (const n of names) {
    const key = `cf/daily/${day}/${n}.gz.age`;
    await bucket.put(key, 'x'.repeat(10));
    artifacts[n] = { key, encBytes: 10 };
  }
  await bucket.put(
    `cf/daily/${day}/manifest.json`,
    JSON.stringify({ version: 2, day, takenAt: new Date(takenAt).toISOString(), artifacts })
  );
  return day;
}
const putDrill = (at: number) =>
  bucket.put('cf/drill.json', JSON.stringify({ lastPassedAt: new Date(at).toISOString() }));

beforeEach(async () => {
  sent = [];
  telegramUp = true;
  for (const o of (await bucket.list()).objects) await bucket.delete(o.key);
  await runInDurableObject(stub(), (_i, state) => {
    state.storage.sql.exec('DELETE FROM backup_watch');
  });
  await putDrill(T0 - DAY);
});

describe('backup age', () => {
  it('a complete set from last night is silent', async () => {
    await putSet(T0 - 2 * HOUR);
    await ticks(T0, 3);
    expect(sent).toEqual([]);
  });

  it('an old backup pages once, not every tick, and says so when a new one arrives', async () => {
    await putSet(T0 - 25 * HOUR);
    await round(T0);
    expect(sent).toEqual([]); // 25 h: inside the limit
    await ticks(T0 + 2 * HOUR, 6);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('BACKUP ALARM: The newest complete data backup is 27 hours old');
    await putSet(T0 + 8 * HOUR);
    await ticks(T0 + 10 * HOUR, 3);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('BACKUP OK AGAIN');
  });

  it('no backup at all pages once', async () => {
    await ticks(T0, 4);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('No data backup is stored at all');
  });

  const breakage: [string, (day: string) => Promise<unknown>][] = [
    ['an object the manifest names is gone', d => bucket.delete(`cf/daily/${d}/do-s1.gz.age`)],
    ['an object is cut short', d => bucket.put(`cf/daily/${d}/d1-ebda-platform.gz.age`, 'x')],
    ['the manifest is not JSON', d => bucket.put(`cf/daily/${d}/manifest.json`, '{"version":2,')],
    ['the manifest was never written', d => bucket.delete(`cf/daily/${d}/manifest.json`)],
    ['the sign-in database is missing', () => putSet(T0 - HOUR, ['d1-ebda-platform', 'do-s1'])],
    ['no store is in the set', () => putSet(T0 - HOUR, NAMES.slice(0, 2))],
    ['the set claims a future date', () => putSet(T0 - HOUR).then(futureDate)],
  ];
  async function futureDate(day: string) {
    const key = `cf/daily/${day}/manifest.json`;
    const m = (await (await bucket.get(key))!.json()) as Record<string, unknown>;
    await bucket.put(key, JSON.stringify({ ...m, takenAt: '2027-12-08T00:00:00Z' }));
  }
  for (const [name, damage] of breakage)
    it(`an incomplete newest set does not count: ${name}`, async () => {
      await putSet(T0 - 28 * HOUR); // the last good one
      await damage(await putSet(T0 - HOUR));
      await ticks(T0, 3);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain('is 28 hours old');
    });
});

const unreadable = {
  get: () => Promise.reject(new Error('r2 down')),
  list: () => Promise.reject(new Error('r2 down')),
} as unknown as BackupReader;

describe('unreadable storage', () => {
  const broken = unreadable;

  it('one failed read is not an alarm', async () => {
    await putSet(T0 - 2 * HOUR);
    await round(T0, broken);
    await ticks(T0 + HOUR, 2);
    expect(sent).toEqual([]);
  });

  it('two rounds in a row page once, then stay quiet', async () => {
    await ticks(T0, 12, broken);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('cannot be read');
  });
});

describe('delivery', () => {
  it('a message Telegram did not take is sent again next round, and only then counts as told', async () => {
    telegramUp = false;
    await ticks(T0, 2);
    expect(sent).toEqual([]);
    telegramUp = true;
    await ticks(T0 + 3 * HOUR, 3);
    expect(sent).toHaveLength(1);
  });

  it('a new problem pages even when the "good again" message before it never arrived', async () => {
    await round(T0); // nothing stored: first page
    expect(sent).toHaveLength(1);
    telegramUp = false;
    await putSet(T0 + HOUR);
    await ticks(T0 + 2 * HOUR, 2); // good again, Telegram does not take it
    telegramUp = true;
    await ticks(T0 + 30 * HOUR, 3); // that set is 29 h old by now: a second, separate problem
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('BACKUP ALARM: The newest complete data backup is 29 hours old');
  });

  it('a second problem soon after an undelivered "good again" pages at once, not a day later', async () => {
    await round(T0);
    telegramUp = false;
    const day = await putSet(T0 + HOUR);
    await round(T0 + 2 * HOUR); // good again, not delivered
    telegramUp = true;
    await bucket.delete(`cf/daily/${day}/manifest.json`);
    await round(T0 + 3 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('BACKUP ALARM');
  });

  it('a fault that lasts is repeated once a day: 7 days of hourly checks are 7 messages, then one all-clear', async () => {
    const pagedAt: number[] = [];
    for (let h = 0; h < 7 * 24; h++) {
      await putDrill(T0 + h * HOUR); // only the backup is at fault
      const before = sent.length;
      await round(T0 + h * HOUR);
      if (sent.length > before) pagedAt.push(h);
    }
    expect(pagedAt).toEqual([0, 24, 48, 72, 96, 120, 144]);
    expect(sent.every(m => m.includes('BACKUP ALARM'))).toBe(true);
    await putSet(T0 + 7 * DAY);
    await ticks(T0 + 7 * DAY, 3);
    expect(sent.slice(7)).toEqual([expect.stringContaining('BACKUP OK AGAIN')]);
  });

  it('the all-clear survives a refused message followed by a failed read: exactly one arrives', async () => {
    await round(T0);
    telegramUp = false;
    await putSet(T0 + HOUR);
    await round(T0 + 2 * HOUR); // good again, Telegram refuses
    telegramUp = true;
    await round(T0 + 3 * HOUR, unreadable); // one failed read is not an alarm
    expect(sent).toHaveLength(1);
    await ticks(T0 + 4 * HOUR, 4);
    expect(sent.slice(1)).toEqual([expect.stringContaining('BACKUP OK AGAIN')]);
  });
});

describe('restore drill', () => {
  beforeEach(() => putSet(T0 - HOUR));

  it('pages once when the last passed drill is over 8 days old', async () => {
    await putDrill(T0 - 9 * DAY);
    await ticks(T0, 5);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('restore drill is 9 days old');
  });

  it('a missing record waits two days (the backup job writes the first one), then pages once', async () => {
    await bucket.delete('cf/drill.json');
    await ticks(T0, 2);
    expect(sent).toEqual([]);
    for (let h = 3; h <= 60; h++) {
      if (h % 20 === 0) await putSet(T0 + h * HOUR);
      await round(T0 + h * HOUR);
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('No passed restore drill');
  });
});
