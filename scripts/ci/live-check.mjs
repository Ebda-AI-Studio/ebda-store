#!/usr/bin/env node
/**
 * After a deploy was verified: look at it as a visitor, on every kind of address (register rows 953, 695, 931).
 *   web       a shop on the store zone, a shop on its own domain, and the old shop address
 *   admin     store.ebda.app
 *   accounts  accounts.ebda.app
 *   api       api.ebda.app (commit from /health, the first-party API header class)
 *   company   ebdaaistudio.com (a static Worker: no /health commit, so only the page and its headers)
 * Each address must serve THIS commit (/health) and the security headers of its kind (scripts/foundation/headers-live.mjs).
 * Only public GETs: no key, no sign-in, nothing written. A failure makes the deploy run red and sends the alarm; it does NOT roll back
 * (the rollback belongs to deploy-guard.mjs, which ran before). Cloudflare's live cron list needs a key, so it is not read here.
 *
 *   node scripts/ci/live-check.mjs --app web|admin|accounts|api|company --sha <commit>     (env EBDA_STORE_ZONE_ENABLED, as for the Worker)
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkHeaders } from '../foundation/headers-live.mjs';
import { storeAddress } from './store-zone.mjs';

/**
 * Host classes this repo needs before the vendored foundation policy has them. The api class is identical to `accounts` (fdn#389 adds it
 * to the policy; the day the vendored policy has `api` that one is used and the alias below is ignored). The company site serves one
 * third party, Cloudflare Web Analytics, so it declares exactly that. Move `company` to the foundation policy with the next bump.
 */
export function withLocalClasses(policy) {
  const c = policy.classes;
  return {
    ...policy,
    classes: {
      ...c,
      api: c.api ?? c.accounts,
      company: c.company ?? {
        csp: 'enforced',
        hsts: { minAge: 31536000, includeSubDomains: true },
        frameAncestorsAllow: ["'none'"],
        uses: ['cloudflare-insights'],
      },
    },
  };
}

const SHOP = 'ameliaaurum'; // our own test shop: it has all three kinds of address
const SHOP_DOMAIN = 'https://ameliaaurum.com';

/** [{ cls, origin, path }] - cls is the host class of headers-live.policy.json. */
export function addresses(app, zoneFlag) {
  if (app === 'admin') return [{ cls: 'admin', origin: 'https://store.ebda.app', path: '/login' }];
  if (app === 'accounts')
    return [{ cls: 'accounts', origin: 'https://accounts.ebda.app', path: '/' }];
  if (app === 'api') return [{ cls: 'api', origin: 'https://api.ebda.app', path: '/health' }];
  if (app === 'company')
    return [{ cls: 'company', origin: 'https://ebdaaistudio.com', path: '/', noCommit: true }];
  if (app !== 'web') throw new Error(`unknown app "${app}"`);
  // a shop on the store zone is a storefront that the editor may frame: class slug-host, not the stricter class `myebda`
  const shops = new Set([storeAddress(SHOP, zoneFlag), storeAddress(SHOP, 'false')]);
  return [
    ...[...shops].map(origin => ({ cls: 'slug-host', origin, path: '/ar' })),
    { cls: 'custom-domain', origin: SHOP_DOMAIN, path: '/ar' },
  ];
}

/** Problems as readable lines; empty = fine. */
export async function liveProblems({ app, sha, zoneFlag, policy, fetchImpl = fetch }) {
  const out = [];
  policy = withLocalClasses(policy);
  const timed = (url, init) =>
    fetchImpl(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) });
  for (const { cls, origin, path, noCommit } of addresses(app, zoneFlag)) {
    try {
      if (!noCommit) {
        const res = await timed(`${origin}/health`);
        const body = await res.json();
        if (!res.ok || body.commit !== sha)
          out.push(`${origin}/health: ${res.status}, commit ${body.commit ?? 'missing'}`);
      }
      const page = await timed(`${origin}${path}`);
      if (page.status !== 200) out.push(`${origin}${path}: ${page.status}`);
    } catch (e) {
      out.push(`${origin}: no usable answer (${e.message})`);
      continue;
    }
    const targets = [{ cls, url: `${origin}${path}` }];
    for (const r of await checkHeaders({ targets, policy, fetchImpl: timed }))
      if (!r.ok) out.push(`${r.url} ${r.name}: ${r.detail}`);
  }
  return out;
}

async function main(argv) {
  const val = k => argv[argv.indexOf(`--${k}`) + 1];
  const policy = JSON.parse(
    readFileSync(new URL('../foundation/headers-live.policy.json', import.meta.url), 'utf8')
  );
  const opts = {
    app: val('app'),
    sha: val('sha'),
    zoneFlag: process.env.EBDA_STORE_ZONE_ENABLED,
    policy,
  };
  if (!/^[0-9a-f]{40}$/.test(opts.sha ?? '')) throw new Error('--sha must be a full commit');
  let problems = [];
  // the edge may serve the previous version for a moment: three looks, the last one counts
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(r => setTimeout(r, 20_000));
    problems = await liveProblems(opts);
    if (!problems.length) {
      console.log(`live-check ${opts.app}: commit and headers are right on every address`);
      return 0;
    }
  }
  for (const p of problems) console.error(`::error::live-check ${opts.app}: ${p}`);
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    e => {
      console.error(`::error::live-check: ${e.message}`);
      process.exit(2);
    }
  );
