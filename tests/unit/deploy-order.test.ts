/**
 * Ruling DEPLOY-ORDER-1: one push that changes accounts and the API must deploy accounts first (store#1191: the API
 * enforced staff 2FA 99 s before the accounts enrolment page was live). The pairs live in scripts/ci/deploy-order.json;
 * the dependent workflow carries an `order` job that its `deploy` job needs. These tests fail if that job is removed,
 * no longer gates the deploy, or if the predecessor's path list stops being the single definition.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain .mjs
import { loadOrder, predecessorsToWaitFor, waitForCommit } from '../../scripts/ci/deploy-order.mjs';
// @ts-expect-error plain .mjs
import { triggerPaths } from '../../scripts/ci/deploy-plan.mjs';

const WF = path.resolve(__dirname, '../../.github/workflows');
const read = (app: string) => readFileSync(path.join(WF, `cf-${app}-deploy.yml`), 'utf8');
const jobBlock = (text: string, job: string) =>
  (text.split(/^jobs:\n/m)[1] ?? '')
    .split(/^(?= {2}[A-Za-z0-9_-]+:\n)/m)
    .find(j => j.startsWith(`  ${job}:\n`)) ?? '';
const table = loadOrder() as Record<string, { after: string; probe: string }[]>;
const SHA = 'a'.repeat(40);

describe('the order table', () => {
  it('has accounts -> api', () => {
    expect(table.api).toEqual([{ after: 'accounts', probe: 'https://accounts.ebda.app/health' }]);
  });
  for (const [app, preds] of Object.entries(table)) {
    describe(`${app} deploys after ${preds.map(p => p.after).join(', ')}`, () => {
      const text = read(app);
      const order = jobBlock(text, 'order');
      const deploy = jobBlock(text, 'deploy');
      it('has an order job that runs the wait script for this app', () => {
        expect(order, `cf-${app}-deploy.yml lost its order job`).not.toBe('');
        expect(order).toContain(`node scripts/ci/deploy-order.mjs --app ${app} `);
        expect(order).toMatch(/^ {4}timeout-minutes:\s*\d+/m);
      });
      it('the deploy job needs the order job (the wait precedes the deploy)', () => {
        expect(deploy).toMatch(/^ {4}needs: \[[^\]]*\border\b[^\]]*\]/m);
      });
      it('the order job never deploys', () => {
        expect(order).not.toMatch(/wrangler (deploy|rollback)/);
        expect(order).not.toMatch(/npm ci/);
      });
      const waitStep = () => {
        const steps = order.split(/^ {6}- /m).slice(1);
        return steps.filter(st => st.includes('scripts/ci/deploy-order.mjs'));
      };
      const ifLine = (block: string) => /^ {4}if: (.*)$/m.exec(block)?.[1];
      it('exactly one wait step, and its run line cannot be swallowed', () => {
        const [step, ...extra] = waitStep();
        expect(step, 'wait step missing').toBeDefined();
        expect(extra).toHaveLength(0);
        const run = /^(?: {8})?run: (.*)$/m.exec(step)?.[1] ?? '';
        expect(run.startsWith('node scripts/ci/deploy-order.mjs')).toBe(true);
        expect(run).not.toMatch(/\|\||;|&&|\|\s|\btrue\b|\bexit 0\b/);
        expect(step).not.toMatch(/^(?: {8})?if:/m);
        expect(step).not.toMatch(/continue-on-error/);
      });
      it('neither the order job nor any of its steps can continue on error', () => {
        expect(order).not.toMatch(/continue-on-error/);
      });
      it('the order job runs under exactly the same `if:` as the deploy job', () => {
        expect(ifLine(order)).toBeDefined();
        expect(ifLine(order)).toBe(ifLine(deploy));
      });
      it('the wait window is positive and shorter than the order job timeout', () => {
        const window = Number(/--window (\d+)/.exec(order)?.[1]);
        const timeoutMin = Number(/^ {4}timeout-minutes:\s*(\d+)/m.exec(order)?.[1]);
        expect(window).toBeGreaterThan(0);
        expect(window).toBeLessThan(timeoutMin * 60);
        expect(window).toBeGreaterThanOrEqual(600);
      });
      it('notify-failure pages when the order job fails, not only the deploy', () => {
        const n = jobBlock(text, 'notify-failure');
        expect(n).toMatch(/^ {4}needs: \[[^\]]*\border\b[^\]]*\]/m);
        expect(n).toMatch(/needs\.order\.result == 'failure'/);
        expect(n).toMatch(/needs\.deploy\.result == 'failure'/);
      });
      it.each(preds)(
        'predecessor $after reports its commit on /health and has a push.paths list',
        p => {
          expect(triggerPaths(read(p.after), { includeGithub: true }).length).toBeGreaterThan(0);
          expect(p.probe).toMatch(/^https:\/\/[^/]+\/health$/);
          expect(read(p.after)).toContain(`${p.probe}|200`);
        }
      );
    });
  }
});

describe('predecessorsToWaitFor reads the predecessor workflow path list (one definition)', () => {
  // computePlan is stubbed to deploy: the path filter is what is under test (deploy-plan.test.ts covers the plan itself).
  const run = (files: string[], event = 'push') =>
    predecessorsToWaitFor(
      { app: 'api', event, before: 'b'.repeat(40), sha: SHA },
      {
        changedFiles: () => files,
        // stand-in for deploy-plan; the real one is covered by deploy-plan.test.ts
        computePlan: () => ({ deploy: true, reason: 'changed' }),
      }
    ).map((w: { after: string }) => w.after);
  it('waits when the push changes accounts', () => {
    expect(run(['apps/accounts/src/app.ts', 'apps/api/src/x.ts'])).toEqual(['accounts']);
  });
  it('waits for every apps/ path the accounts workflow lists, read from the workflow file', () => {
    const globs = triggerPaths(read('accounts')).filter((g: string) => g.startsWith('apps/'));
    expect(globs.length).toBeGreaterThan(0);
    for (const glob of globs) expect(run([glob.replace('**', 'x.ts')]), glob).toEqual(['accounts']);
  });
  it('a push changing only the accounts workflow file still triggers it (GitHub does; deploy-plan then decides)', () => {
    expect(run(['.github/workflows/cf-accounts-deploy.yml'])).toEqual(['accounts']);
  });
  it('honours the plan verdict: accounts triggered but not deploying means no wait', () => {
    const w = predecessorsToWaitFor(
      { app: 'api', event: 'push', before: 'b'.repeat(40), sha: SHA },
      {
        changedFiles: () => ['apps/accounts/src/app.ts'],
        computePlan: () => ({ deploy: false, reason: 'skip' }),
      }
    );
    expect(w).toEqual([]);
  });
  it('does not wait when accounts is untouched, or on workflow_dispatch', () => {
    expect(run(['apps/api/src/x.ts'])).toEqual([]);
    expect(run(['apps/accounts/src/app.ts'], 'workflow_dispatch')).toEqual([]);
  });
});

describe('waitForCommit', () => {
  const mk = (bodies: Array<{ status?: number; body: unknown } | Error>, desc = false) => {
    let t = 0;
    let i = 0;
    return {
      now: () => t,
      sleep: async (ms: number) => void (t += ms),
      log: () => {},
      fetchHealth: async () => {
        const b = bodies[Math.min(i++, bodies.length - 1)];
        if (b instanceof Error) throw b;
        return { status: b.status ?? 200, body: JSON.stringify(b.body) };
      },
      isDescendant: async () => desc,
    };
  };
  const args = { probe: 'https://x/health', sha: SHA, windowMs: 60_000, intervalMs: 10_000 };
  const live = (c: string) => ({ body: { status: 'ok', commit: c } });
  it('passes once the live commit equals the sha', async () => {
    expect((await waitForCommit(args, mk([live('c'.repeat(40)), live(SHA)]))).ok).toBe(true);
  });
  it('passes when a newer descendant is already live', async () => {
    expect((await waitForCommit(args, mk([live('d'.repeat(40))], true))).ok).toBe(true);
  });
  it('FAILS (never passes silently) when the commit never arrives', async () => {
    const r = await waitForCommit(args, mk([live('c'.repeat(40))]));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(SHA);
  });
  it('FAILS when the health endpoint is down or unhealthy', async () => {
    expect((await waitForCommit(args, mk([new Error('boom')]))).ok).toBe(false);
    expect(
      (await waitForCommit(args, mk([{ status: 503, body: { status: 'down', commit: SHA } }]))).ok
    ).toBe(false);
  });
});
