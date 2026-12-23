// Is a merged change live? Real Worker and Durable Object; GitHub, the apps and Telegram answer with made-up data.
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { runGapWatch } from '../src/backup-watch';
import { NOT_COMPARED, WATCHED_APPS } from '../src/deploy-paths';
import { runDeployWatch } from '../src/deploy-watch';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-22T05:00:00Z');
const MAIN = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const OLDER = 'c'.repeat(40);
const stub = () => env.STATUS_STORE.get(env.STATUS_STORE.idFromName('global'));

let sent: string[] = [];
let asked: { url: string; init: RequestInit }[] = [];
let live: string;
let changed: string[];
let githubDown: boolean;
let appDown: boolean;
let compareDown: boolean;
let telegramDown: boolean;
let renamedFrom: boolean;

const send = async (_url: string, init: RequestInit) => {
  if (telegramDown) return new Response('no', { status: 500 });
  sent.push(String((JSON.parse(String(init.body)) as { text: string }).text));
  return new Response('{"ok":true}');
};
const ask = async (url: string, init: RequestInit) => {
  asked.push({ url, init });
  if (url === WATCHED_APPS.api!.health)
    return appDown ? new Response('no', { status: 503 }) : Response.json({ commit: live });
  if (githubDown) return new Response('API rate limit exceeded', { status: 403 });
  if (url.endsWith('/commits/main')) return new Response(MAIN);
  if (compareDown) return new Response('no', { status: 500 });
  return Response.json({
    status: 'ahead',
    total_commits: 2,
    files: changed.map(filename => ({
      filename,
      ...(renamedFrom ? { previous_filename: `${filename}.old` } : {}),
    })),
    commits: [
      { commit: { message: 'fix(api): one (#101)\n\nbody (#999)' } },
      { commit: { message: 'fix(web): two (#102)' } },
    ],
  });
};
const alerts = {
  TELEGRAM_BOT_TOKEN: 't',
  TELEGRAM_ALERT_CHAT_ID: '42',
  GITHUB_REPOSITORY: 'acme/made-up',
};
const round = (now: number) =>
  runDeployWatch(alerts, stub(), {
    now,
    send,
    ask,
  });
/** One tick with the gap watch beside it, as the cron runs them. Its run list is refused while GitHub is down. */
async function both(now: number, onUnknown?: (what: string) => void) {
  await runDeployWatch(alerts, stub(), { now, send, ask, onUnknown });
  await runGapWatch(alerts, stub(), {
    now,
    send,
    ask: async () =>
      githubDown
        ? new Response('API rate limit exceeded', { status: 403 })
        : Response.json({
            workflow_runs: [
              { updated_at: new Date(now - HOUR).toISOString(), conclusion: 'success' },
            ],
          }),
  });
}
/** The five-minute ticks of the cron over a span. */
async function ticks(from: number, to: number) {
  for (let t = from; t <= to; t += 5 * MIN) await round(t);
}

beforeEach(async () => {
  sent = [];
  asked = [];
  live = OLD;
  changed = ['apps/api/src/index.ts'];
  githubDown = false;
  appDown = false;
  compareDown = false;
  telegramDown = false;
  renamedFrom = false;
  await runInDurableObject(stub(), (_i, state) => {
    state.storage.sql.exec('DELETE FROM github_note');
    state.storage.sql.exec('DELETE FROM backup_watch');
    state.storage.sql.exec('DELETE FROM deploy_watch');
  });
});

describe('what is asked', () => {
  it('one GitHub request a round while the app serves main, without a key', async () => {
    live = MAIN;
    await ticks(T0, T0 + HOUR - 5 * MIN);
    const github = asked.filter(a => a.url.startsWith('https://api.github.com/'));
    expect(github).toHaveLength(2); // two rounds in the hour
    expect(asked.every(a => !new Headers(a.init.headers).has('authorization'))).toBe(true);
    expect(asked.every(a => !a.init.method || a.init.method === 'GET')).toBe(true);
    expect(sent).toEqual([]);
  });
});

describe('an app behind main', () => {
  it('is said once after three hours, with since when and the PRs, and once when it has caught up', async () => {
    await ticks(T0, T0 + 3 * HOUR - 5 * MIN);
    expect(sent).toEqual([]);
    await ticks(T0 + 3 * HOUR, T0 + 30 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('NOT DEPLOYED: api has been behind main since 2026-12-22 05:00 UTC');
    expect(sent[0]).toContain('Missing: #102, #101');
    expect(sent[0]).not.toContain('#999');
    expect(sent[0]).toContain('gh workflow run cf-api-deploy.yml -R acme/made-up --ref main');
    expect(asked.some(a => a.url.includes('/repos/acme/made-up/commits/main'))).toBe(true);
    expect(sent[0]).toContain(
      'Not compared: web, admin, accounts, orders, company, docs, help, marketing, status.'
    );
    live = MAIN;
    await ticks(T0 + 31 * HOUR, T0 + 33 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('DEPLOYED: api has every change to it again');
    expect(sent[1]).toContain(NOT_COMPARED);
  });

  it('but with none of its files changed is silent', async () => {
    changed = [
      'apps/web/app/page.tsx',
      'docs/x.md',
      'package-lock.json',
      '.github/workflows/a.yml',
    ];
    await ticks(T0, T0 + 24 * HOUR);
    expect(sent).toEqual([]);
  });

  it('with more changes than GitHub lists, none of them its own, is "cannot read", not a gap', async () => {
    changed = Array.from({ length: 300 }, (_, i) => `apps/web/${i}.ts`);
    await ticks(T0, T0 + 8 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT READ: api changes');
    expect(sent[0]).not.toContain('NOT DEPLOYED');
  });

  it('with 150 renamed files, none its own, is silent: the limit is on entries, not names', async () => {
    renamedFrom = true;
    changed = Array.from({ length: 150 }, (_, i) => `apps/web/${i}.ts`);
    await ticks(T0, T0 + 8 * HOUR);
    expect(sent).toEqual([]);
  });

  it('is still told, and still told caught up, after Telegram was down', async () => {
    telegramDown = true;
    await ticks(T0, T0 + 4 * HOUR);
    telegramDown = false;
    await ticks(T0 + 4 * HOUR + 5 * MIN, T0 + 6 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('NOT DEPLOYED: api');
    telegramDown = true;
    live = MAIN;
    await ticks(T0 + 6 * HOUR + 5 * MIN, T0 + 8 * HOUR);
    telegramDown = false;
    await ticks(T0 + 8 * HOUR + 5 * MIN, T0 + 9 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('DEPLOYED: api has every change to it again');
  });

  it('that catches up in time says nothing at all', async () => {
    await ticks(T0, T0 + 2 * HOUR);
    live = MAIN;
    await ticks(T0 + 2 * HOUR + 5 * MIN, T0 + 12 * HOUR);
    expect(sent).toEqual([]);
  });

  it('starts its three hours again when another version goes live', async () => {
    await ticks(T0, T0 + 2 * HOUR);
    live = OLDER;
    await ticks(T0 + 2 * HOUR + 30 * MIN, T0 + 5 * HOUR);
    expect(sent).toEqual([]);
    await ticks(T0 + 5 * HOUR + 5 * MIN, T0 + 6 * HOUR);
    expect(sent).toHaveLength(1);
  });
});

describe('what cannot be read is its own state', () => {
  it('GitHub refusing: one message from both watches, and an open gap is not called deployed', async () => {
    await ticks(T0, T0 + 3 * HOUR);
    expect(sent).toHaveLength(1);
    githubDown = true;
    const notKnown: string[] = [];
    for (let t = T0 + 3 * HOUR + 30 * MIN; t <= T0 + 12 * HOUR; t += 5 * MIN) {
      await both(t, what => notKnown.push(what));
    }
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('CANNOT ASK GITHUB');
    expect(sent[1]).toContain('HTTP 403');
    expect(sent[1]).toContain(
      'whether the deploy gap check runs and whether api is behind main is not known'
    );
    expect(sent[1]).toContain(NOT_COMPARED);
    expect(notKnown[0]).toBe('whether api is behind main is not known (HTTP 403)');
  });

  it('one refused round of the comparison, then an answer: nothing is sent', async () => {
    live = MAIN;
    githubDown = true;
    await runDeployWatch({}, stub(), { now: T0, send, ask });
    githubDown = false;
    for (let t = T0 + 30 * MIN; t <= T0 + 3 * HOUR; t += 5 * MIN) await both(t);
    expect(sent).toEqual([]);
  });

  it('only the comparison refused: still the one GitHub message, and one when it answers again', async () => {
    compareDown = true;
    for (let t = T0; t <= T0 + 6 * HOUR; t += 5 * MIN) await both(t);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT ASK GITHUB');
    compareDown = false;
    live = MAIN;
    for (let t = T0 + 6 * HOUR + 5 * MIN; t <= T0 + 9 * HOUR; t += 5 * MIN) await both(t);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('GITHUB ANSWERS AGAIN');
  });

  it('the app not answering: said once, and said when it answers again', async () => {
    appDown = true;
    await ticks(T0, T0 + 6 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT READ: api');
    expect(sent[0]).toContain('HTTP 503');
    expect(sent[0]).toContain(NOT_COMPARED);
    appDown = false;
    live = MAIN;
    await ticks(T0 + 6 * HOUR + 30 * MIN, T0 + 9 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('CAN READ AGAIN: api');
  });

  it('the app not answering beside the gap watch: only the comparison speaks', async () => {
    appDown = true;
    for (let t = T0; t <= T0 + 6 * HOUR; t += 5 * MIN) await both(t);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CANNOT READ: api');
  });
});
