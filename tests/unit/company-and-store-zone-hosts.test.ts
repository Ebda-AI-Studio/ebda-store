import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';

/**
 * Ruling DOMAINS-1130-B / M09 (base domain is ONE setting): `BRAND.hosts.storeZone` is the only place the literal store-zone
 * host is written in code or config. Everything else derives from it. A live probe in a deploy workflow may name a real store
 * host; each such file is listed here with its reason, so adding another is a visible decision.
 */
const ALLOWED_LITERAL_FILES: Record<string, string> = {
  'packages/shared/src/brand/index.ts': 'the ONE definition (STORE_ZONE)',
  'packages/shared/src/foundation/facts.ts':
    'the vendored foundation facts module (store.zone fact); the Store BRAND still owns the setting',
  '.github/workflows/cf-media-cors.yml':
    'live CORS probe against a real store host (verification only)',
};

const tracked = (): string[] =>
  execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(
      f =>
        f &&
        !/^(docs|tests|node_modules)\//.test(f) &&
        !/__tests__|workers-test|\.md$|package-lock\.json$/.test(f)
    );

/** True when a line names the store zone as a HOST token: exactly the zone or a subdomain of it (parsed, not a substring). */
const namesZone = (line: string): boolean =>
  (line.match(/[a-z0-9*-]+(?:\.[a-z0-9*-]+)+/gi) ?? []).some(h => {
    const host = h.toLowerCase();
    return host === BRAND.hosts.storeZone || host.endsWith(`.${BRAND.hosts.storeZone}`);
  });

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*|#)/.test(line);

describe('the store zone host is ONE setting (BRAND.hosts.storeZone)', () => {
  it('is myebda.com, with the wildcard derived from it', () => {
    expect(BRAND.hosts.storeZone).toBe('myebda.com');
    expect(BRAND.hosts.acceptedStoreSuffixes).toContain(`.${BRAND.hosts.storeZone}`);
  });

  it('no code, workflow or wrangler config spells the literal outside the allowed files', () => {
    const offenders: string[] = [];
    for (const f of tracked()) {
      let text: string;
      try {
        text = readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      const hit = text.split('\n').some(l => !isComment(l) && namesZone(l));
      if (hit && !(f in ALLOWED_LITERAL_FILES)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it('every allowed file still needs its exemption', () => {
    for (const f of Object.keys(ALLOWED_LITERAL_FILES))
      expect(
        readFileSync(f, 'utf8')
          .split('\n')
          .some(l => namesZone(l)),
        f
      ).toBe(true);
  });
});

describe('company site routing (ebdaaistudio.com)', () => {
  const wrangler = readFileSync('apps/company/wrangler.jsonc', 'utf8');
  const routes: { pattern: string; custom_domain?: boolean; zone_name?: string }[] = JSON.parse(
    wrangler.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')
  ).routes;

  it('serves the apex as a custom domain plus the zone route that beats any wildcard (www is a separate Worker)', () => {
    const host = BRAND.hosts.company;
    expect(routes).toContainEqual({ pattern: host, custom_domain: true });
    expect(routes).toContainEqual({ pattern: `${host}/*`, zone_name: host });
  });

  it('claims no other host and none of the store zone', () => {
    for (const r of routes) {
      const h = r.pattern.replace(/\/\*$/, '');
      expect(h === BRAND.hosts.company || h.endsWith(`.${BRAND.hosts.company}`)).toBe(true);
      expect(r.pattern).not.toContain(BRAND.hosts.storeZone);
    }
  });

  it('www is its own redirect Worker on the www custom domain, and 301s to the apex with path and query kept', async () => {
    const www = readFileSync('apps/company/wrangler.www.jsonc', 'utf8');
    expect(www).toContain('"name": "ebda-company-www"');
    expect(www).toContain(`"pattern": "www.${BRAND.hosts.company}", "custom_domain": true`);
    const { default: worker } = await import('../../apps/company/src/www-redirect');
    const r = worker.fetch(new Request(`https://www.${BRAND.hosts.company}/en/services/?a=1`));
    expect(r.status).toBe(301);
    expect(r.headers.get('location')).toBe(`https://${BRAND.hosts.company}/en/services/?a=1`);
    for (const host of [
      BRAND.hosts.company,
      `www.${BRAND.hosts.company}.evil.example`,
      `www.evil.example`,
      `evil-www.${BRAND.hosts.company}`,
      `www.${BRAND.hosts.storeZone}`,
      `a.www.${BRAND.hosts.company}`,
    ]) {
      const x = worker.fetch(new Request(`https://${host}/en/?next=//evil.example`));
      expect(x.status).toBe(404);
      expect(x.headers.get('location')).toBeNull();
    }
    // a path that looks like a protocol-relative URL stays a path on the brand host
    const y = worker.fetch(new Request(`https://www.${BRAND.hosts.company}//evil.example/x`));
    expect(new URL(y.headers.get('location') as string).hostname).toBe(BRAND.hosts.company);
  });

  it('the company deploy workflow probes the apex and is wired to this app only', () => {
    const wf = readFileSync('.github/workflows/cf-company-deploy.yml', 'utf8');
    expect(wf).toContain("'apps/company/**'");
    expect(wf).toContain('--name ebda-company');
    expect(wf).toContain(`https://${BRAND.hosts.company}/|200`);
    expect(wf).toContain('--app company');
    expect(wf).not.toMatch(/apps\/(docs|marketing)/);
  });
});
