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
  it.each(['web', 'admin', 'accounts', 'api', 'company'])(
    'cf-%s-deploy.yml runs it right after the verify step, without the deploy key, and the alarm says what is live',
    app => {
      const wf = yaml.load(
        readFileSync(path.join(ROOT, `.github/workflows/cf-${app}-deploy.yml`), 'utf8')
      ) as any;
      const steps = wf.jobs.deploy.steps;
      const at = steps.findIndex((s: any) => s.id === 'live');
      const step = steps[at];
      // company: its own www-redirect probe sits between the guarded verify and the live check
      const verifyAt = steps.findIndex((s: any) =>
        String(s.name).includes('roll back automatically')
      );
      expect(verifyAt).toBeGreaterThan(-1);
      expect(at - verifyAt).toBe(app === 'company' ? 2 : 1);
      // the storefront (warming) and the API (startup time) have a step after it, and a red check does not skip that one
      const after: Record<string, string[]> = {
        web: ["${{ !cancelled() && steps.live.conclusion != 'skipped' }}"],
        api: ["always() && steps.deploy.conclusion != 'skipped'"],
      };
      expect(steps.slice(at + 1).map((s: any) => s.if)).toEqual(after[app] ?? []);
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

/** What the two live addresses really answer (curl -I, 2026-12-21). The api class and the company class must accept them. */
const LIVE_API = {
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
const LIVE_COMPANY = {
  'content-security-policy':
    "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; script-src-attr 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://api.ebda.app https://cloudflareinsights.com; form-action 'self' https://api.ebda.app; base-uri 'self'; object-src 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
const probe = (app: string, headers: Record<string, string>, commit = SHA) =>
  liveProblems({
    app,
    sha: SHA,
    policy,
    fetchImpl: async (url: string) =>
      String(url).endsWith('/health')
        ? Response.json({ commit }, { headers })
        : new Response('ok', { status: 200, headers }),
  }) as Promise<string[]>;

describe('live check: api and company (register rows 1075, 1097)', () => {
  it('the api is probed at api.ebda.app/health and must serve this commit', async () => {
    expect(addresses('api').map((a: { origin: string }) => a.origin)).toEqual([
      'https://api.ebda.app',
    ]);
    expect(await probe('api', LIVE_API)).toEqual([]);
    expect((await probe('api', LIVE_API, 'c'.repeat(40))).join()).toContain('commit ccc');
  });
  it('the api must keep its CSP and HSTS', async () => {
    const { 'content-security-policy': _csp, ...noCsp } = LIVE_API;
    expect((await probe('api', noCsp)).join()).toContain('Content-Security-Policy');
    const { 'strict-transport-security': _h, ...noHsts } = LIVE_API;
    expect((await probe('api', noHsts)).join()).toContain('Strict-Transport-Security');
  });
  it('the company site is probed on its apex page (no /health commit exists) and must keep its headers', async () => {
    expect(addresses('company')).toEqual([
      { cls: 'company', origin: 'https://ebdaaistudio.com', path: '/', noCommit: true },
    ]);
    expect(await probe('company', LIVE_COMPANY)).toEqual([]);
    const { 'content-security-policy': _csp, ...noCsp } = LIVE_COMPANY;
    expect((await probe('company', noCsp)).join()).toContain('Content-Security-Policy');
  });
  it('a company CSP that blocks its listed third party (Cloudflare Web Analytics) is a problem', async () => {
    const blocked = {
      ...LIVE_COMPANY,
      'content-security-policy': LIVE_COMPANY['content-security-policy'].replace(
        ' https://static.cloudflareinsights.com',
        ''
      ),
    };
    expect((await probe('company', blocked)).join()).toContain('cloudflare-insights');
  });
});
