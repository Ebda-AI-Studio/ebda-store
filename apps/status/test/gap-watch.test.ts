// The deploy gap check runs on GitHub's schedule, which may be late or dropped: real Worker and Durable Object, GitHub and Telegram replaced.
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { runGapWatch } from '../src/backup-watch';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-22T05:00:00Z');
const stub = () => env.STATUS_STORE.get(env.STATUS_STORE.idFromName('global'));

let sent: string[] = [];
let asked: { url: string; init: RequestInit }[] = [];
let github: (now: number) => Response | Promise<Response>;

const send = async (_url: string, init: RequestInit) => {
  sent.push(String((JSON.parse(String(init.body)) as { text: string }).text));
  return new Response('{"ok":true}');
};
const runs = (...list: [number, string][]) =>
  new Response(
    JSON.stringify({
      workflow_runs: list.map(([at, conclusion]) => ({
        updated_at: new Date(at).toISOString(),
        conclusion,
      })),
    })
  );
/** GitHub's last finished run, `age` old at every ask. */
const ranAgo = (age: number) => (now: number) => runs([now - age, 'success']);
const refused = () => new Response('API rate limit exceeded', { status: 403 });

const alerts = {
  TELEGRAM_BOT_TOKEN: 't',
  TELEGRAM_ALERT_CHAT_ID: '42',
  GITHUB_REPOSITORY: 'acme/made-up',
};
const round = (now: number) =>
  runGapWatch(alerts, stub(), {
    now,
    send,
    ask: async (url, init) => {
      asked.push({ url, init });
      return github(now);
    },
  });
/** The five-minute ticks of the cron over a span. */
async function ticks(from: number, to: number) {
  for (let t = from; t <= to; t += 5 * MIN) await round(t);
}

beforeEach(async () => {
  sent = [];
  asked = [];
  github = ranAgo(10 * MIN);
  await runInDurableObject(stub(), (_i, state) => {
    state.storage.sql.exec('DELETE FROM github_note');
    state.storage.sql.exec('DELETE FROM backup_watch');
  });
});

describe('asking GitHub', () => {
  it('asks once every 15 minutes, with a time limit and a name, and says nothing while runs are recent', async () => {
    await ticks(T0, T0 + HOUR - 5 * MIN);
    expect(asked).toHaveLength(4);
    expect(asked[0].url).toContain(
      '/repos/acme/made-up/actions/workflows/cf-deploy-gap.yml/runs?branch=main'
    );
    expect(asked[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(asked[0].init.headers).get('user-agent')).toBe('ebda-status');
    expect(new Headers(asked[0].init.headers).get('authorization')).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe('the check has not run for a day', () => {
  it('one alert when it starts, nothing while it lasts, one when it is over', async () => {
    const last = T0 - 23.5 * HOUR;
    github = () => runs([last, 'success']);
    await ticks(T0, T0 + 30 * MIN);
    expect(sent).toEqual([]); // exactly 24 hours is still inside
    await ticks(T0 + 35 * MIN, T0 + 50 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('DEPLOY GAP CHECK NOT RUNNING');
    expect(sent[0]).toContain('24 hours');
    github = ranAgo(5 * MIN);
    await ticks(T0 + 51 * HOUR, T0 + 53 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('DEPLOY GAP CHECK RUNNING AGAIN');
  });

  it('the longest wait GitHub has put between scheduled starts here is silent', async () => {
    github = ranAgo(21.5 * HOUR);
    await round(T0);
    expect(sent).toEqual([]);
  });

  it('a run that was cancelled or skipped did not check anything', async () => {
    github = now =>
      runs([now - MIN, 'cancelled'], [now - 2 * MIN, 'skipped'], [now - 25 * HOUR, 'failure']);
    await round(T0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('25 hours');
  });

  it('no finished run on record counts as not running', async () => {
    github = () => runs();
    await round(T0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('no finished run');
  });
});

describe('GitHub could not be asked', () => {
  it('three failed tries are silent; the fourth says so once, and says when it is over', async () => {
    github = refused;
    await ticks(T0, T0 + 40 * MIN);
    expect(sent).toEqual([]);
    await ticks(T0 + 45 * MIN, T0 + 30 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT ASK GITHUB');
    expect(sent[0]).toContain('HTTP 403');
    expect(sent[0]).not.toContain('NOT RUNNING');
    github = ranAgo(5 * MIN);
    await ticks(T0 + 31 * HOUR, T0 + 32 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('GITHUB ANSWERS AGAIN');
  });

  it('single answers in a long refusal neither end the alert nor repeat it', async () => {
    let n = 0;
    github = now => (n++ % 8 === 7 ? ranAgo(5 * MIN)(now) : refused());
    await ticks(T0, T0 + 6 * HOUR); // the first answer comes after the alert, then one every two hours
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT ASK GITHUB');
    github = ranAgo(5 * MIN);
    await ticks(T0 + 6 * HOUR + 15 * MIN, T0 + 6 * HOUR + 45 * MIN);
    expect(sent).toHaveLength(1); // three answers in a row are not yet enough
    await ticks(T0 + 7 * HOUR, T0 + 8 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('GITHUB ANSWERS AGAIN');
  });

  it('one answer that shows a recent run ends a "not running" alert at once', async () => {
    github = () => runs([T0 - 30 * HOUR, 'success']);
    await round(T0);
    github = ranAgo(5 * MIN);
    await round(T0 + 15 * MIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('DEPLOY GAP CHECK RUNNING AGAIN');
  });

  it('a failure now and then never alerts', async () => {
    let n = 0;
    github = now => (n++ % 3 === 2 ? ranAgo(5 * MIN)(now) : refused());
    await ticks(T0, T0 + 12 * HOUR);
    expect(sent).toEqual([]);
  });

  it('a time-out and an answer without a run list are failures too', async () => {
    github = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
    await ticks(T0, T0 + 30 * MIN);
    github = () => new Response('{"message":"odd"}');
    await ticks(T0 + 45 * MIN, T0 + 45 * MIN);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT ASK GITHUB');
  });

  it('a failed ask neither ends nor repeats a "not running" alert', async () => {
    github = () => runs([T0 - 30 * HOUR, 'success']);
    await round(T0);
    github = refused;
    await round(T0 + 15 * MIN);
    github = () => runs([T0 - 30 * HOUR, 'success']);
    await round(T0 + 30 * MIN);
    expect(sent).toHaveLength(1);
  });
});
