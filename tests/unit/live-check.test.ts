/** The check after a deploy (scripts/ci/live-check.mjs) can fail for each reason it exists, and the deploy workflows run it truthfully. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
// @ts-expect-error - plain .mjs script, no type declarations
import { addresses, liveProblems } from '../../scripts/ci/live-check.mjs';
import policy from '../../scripts/foundation/headers-live.policy.json';

const ROOT = path.resolve(__dirname, '../..');
const SHA = 'a'.repeat(40);
const HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const run = (over: { commit?: string; status?: number; headers?: Record<string, string> } = {}) =>
  liveProblems({
    app: 'accounts',
    sha: SHA,
    policy,
    fetchImpl: async (url: string) =>
      String(url).endsWith('/health')
        ? Response.json({ commit: over.commit ?? SHA })
        : new Response('', { status: over.status ?? 200, headers: over.headers ?? HEADERS }),
  }) as Promise<string[]>;

describe('live check', () => {
  it('a right answer has no problems', async () => expect(await run()).toEqual([]));
  it('another commit is a problem', async () =>
    expect((await run({ commit: 'b'.repeat(40) })).join()).toContain('commit bbb'));
  it('a page that is not 200 is a problem', async () =>
    expect((await run({ status: 404 })).join()).toContain('404'));
  it.each(Object.keys(HEADERS))('a missing %s is a problem', async name => {
    const headers = { ...HEADERS };
    delete headers[name];
    expect(await run({ headers })).not.toEqual([]);
  });
  it('an address that does not answer is a problem', async () => {
    const fetchImpl = async () => {
      throw new Error('down');
    };
    expect(await liveProblems({ app: 'admin', sha: SHA, policy, fetchImpl })).toHaveLength(1);
  });
  it('the storefront is checked on the store zone, the old address and an own domain', () => {
    expect(addresses('web', 'true').map((a: { origin: string }) => a.origin)).toEqual([
      'https://ameliaaurum.myebda.com',
      'https://ameliaaurum.ebda.app',
      'https://ameliaaurum.com',
    ]);
  });
  it.each(['web', 'admin', 'accounts'])(
    'cf-%s-deploy.yml runs it right after the verify step, without the deploy key, and the alarm says what is live',
    app => {
      const wf = yaml.load(
        readFileSync(path.join(ROOT, `.github/workflows/cf-${app}-deploy.yml`), 'utf8')
      ) as any;
      const steps = wf.jobs.deploy.steps;
      const at = steps.findIndex((s: any) => s.id === 'live');
      const step = steps[at];
      expect(String(steps[at - 1].name)).toContain('roll back automatically');
      // only the storefront has a step after it (warming), and a red check does not skip that one
      expect(steps.slice(at + 1).map((s: any) => s.if)).toEqual(
        app === 'web' ? ["${{ !cancelled() && steps.live.conclusion != 'skipped' }}"] : []
      );
      expect(step).toMatchObject({ id: 'live', env: { CLOUDFLARE_API_TOKEN: '' } });
      expect(step.run).toBe(`node scripts/ci/live-check.mjs --app ${app} --sha "$GITHUB_SHA"`);
      expect(step['continue-on-error']).toBeUndefined();
      expect(wf.jobs.deploy.outputs.live).toBe('${{ steps.live.outcome }}');
      expect(wf.jobs['notify-failure'].steps[0].run).toContain(
        "needs.deploy.outputs.live == 'failure'"
      );
    }
  );
});
