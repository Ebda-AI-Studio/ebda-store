#!/usr/bin/env node
// Shared package is built before config generation in CI. Fail loud if absent.
//
// Route ownership in the ebda.app zone (Ruling EBDA-DEPLOY-1):
//   ebda.app (apex)        → ebda-marketing (its own custom domain; NEVER claimed here)
//   api.ebda.app           → ebda-api (`api.ebda.app/*` route + custom domain)
//   store./orders.ebda.app → ebda-admin / ebda-orders (custom domain + a specific
//                            `<host>/*` zone route — the route is what beats the
//                            storefront wildcard, which runs BEFORE custom domains)
//   <slug>.ebda.app        → ebda-web via the `*.ebda.app/*` zone route
// A `*.ebda.app/*` route does not match the bare apex. Hosts served by something
// else that the wildcard WOULD catch (media. = R2)
// get a Worker-less exclusion route — see docs/DEPLOYMENT.md "Storefront wildcard".
// The inherited Ebda Store `*/*` + apex custom domain was removed because `*/*` would steal the marketing apex; it is back (M-072)
// ONLY together with the explicit apex and accounts routes (ebda-marketing, ebda-accounts) that out-rank it.
const { BRAND } = require('../packages/shared/dist/brand/index.js');
const app = process.argv[2];
const zone = BRAND.domains.marketing;
const host = { admin: BRAND.domains.storeApp, orders: BRAND.domains.orders }[app];
let routes;
if (app === 'web') {
  // `*/*` (M-072, Cloudflare for SaaS): a merchant's own domain (shop.example.com CNAME -> the fallback origin) enters THIS zone
  // and is matched against this zone's Workers routes, so the storefront needs a route for ANY hostname
  // (https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/).
  // It is the LEAST specific pattern, so every explicit route below it still wins (route precedence: most specific pattern
  // wins, https://developers.cloudflare.com/workers/configuration/routing/routes/#matching-behavior). That is only safe because
  // EVERY other hostname in the zone has its own explicit route: apex (ebda-marketing), accounts, api, store, orders, docs, help,
  // status, and media (Worker-less exclusion). tests/unit/cf-route-precedence.test.ts proves it for each; add a route there
  // before adding a hostname served by anything other than the storefront.
  // One wildcard per accepted store suffix, each in ITS OWN zone (Ruling DOMAINS-1: `<slug>.ebda.app` keeps routing so it can
  // 301, `<slug>.ebda.store` is the new home). A route naming a zone that is not in the account FAILS the deploy, so a
  // zone other than the main one is emitted only once EBDA_STORE_ZONE_ENABLED=true (set after the zone is added).
  const storeZoneReady = process.env.EBDA_STORE_ZONE_ENABLED === 'true';
  if (BRAND.domains.storeSuffix !== `.${zone}` && !storeZoneReady) {
    throw new Error(
      `BRAND.domains.storeSuffix is ${BRAND.domains.storeSuffix} but EBDA_STORE_ZONE_ENABLED is not true: refusing to generate routes for a half-flipped state`
    );
  }
  const storeRoutes = BRAND.hosts.acceptedStoreSuffixes
    .map(suffix => ({ pattern: `*${suffix}/*`, zone_name: suffix.slice(1) }))
    .filter(r => r.zone_name === zone || storeZoneReady);
  routes = [...storeRoutes, { pattern: '*/*', zone_name: zone }];
} else if (host) {
  routes = [
    { pattern: host, custom_domain: true },
    { pattern: `${host}/*`, zone_name: zone },
  ];
} else {
  throw new Error(`Unsupported Cloudflare app: ${app}`);
}
process.stdout.write(`  "routes": ${JSON.stringify(routes, null, 2).replace(/\n/g, '\n  ')},\n`);
