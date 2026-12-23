/**
 * A planning job that fails or runs out of time leaves `deploy` skipped. An alert that only watches `deploy` then says nothing, and the
 * push is silently not live (review r3-92).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

const DIR = path.resolve(__dirname, '../../.github/workflows');

/* eslint-disable @typescript-eslint/no-explicit-any */
const load = (f: string) => yaml.load(readFileSync(path.join(DIR, f), 'utf8')) as any;
const FILES = readdirSync(DIR)
  .filter(f => f.endsWith('.yml'))
  .filter(f => load(f).jobs?.plan);

describe('deploy planning alerts', () => {
  it('finds every workflow that plans its deploy', () =>
    expect(FILES.length).toBeGreaterThanOrEqual(10));

  it.each(FILES)('%s alerts when the planning job fails, is cancelled or times out', file => {
    const job = load(file).jobs['notify-plan-failure'];
    expect(job.needs).toEqual(['plan']);
    expect(job.if).toBe(
      "always() && (needs.plan.result == 'failure' || needs.plan.result == 'cancelled')"
    );
  });

  // A newer push only drops a run that has not started, and such a run runs no job: it cannot page.
  it.each(FILES)('%s never cancels a running deploy for a newer one', file => {
    expect(load(file).concurrency['cancel-in-progress']).toBe(false);
  });

  it.each(FILES)('%s sends a message that says nothing was deployed', file => {
    const script = load(file).jobs['notify-plan-failure'].steps[0].run as string;
    const sent = spawnSync('bash', ['-c', `curl() { printf '%s\\n' "$@" >&2; }\n${script}`], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        TELEGRAM_BOT_TOKEN: 't',
        TELEGRAM_ALERT_CHAT_ID: 'c',
        WORKFLOW: 'Deploy',
        SHA: 'a'.repeat(40),
        RUN_URL: 'https://example.test/run',
      },
    }).stderr;
    expect(sent).toContain('DEPLOY NOT STARTED: Deploy at aaaaaaaaa');
    expect(sent).toContain('nothing was deployed');
    expect(sent).toContain('https://example.test/run');
  });
});
