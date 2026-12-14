#!/usr/bin/env node
/**
 * The public address of a shop for CI scripts that run without a build (deploy check, warm step, production smoke).
 * The store zone is ONE setting (STORE_ZONE in packages/shared/src/brand); it is in use only while EBDA_STORE_ZONE_ENABLED is exactly `true`,
 * the same reading as the Worker's. Pinned against storeOrigin() by tests/unit/store-zone-ci-address.test.ts.
 *
 *   EBDA_STORE_ZONE_ENABLED=true node scripts/ci/store-zone.mjs <slug>    prints https://<slug>.<zone>
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OLD_ZONE = 'ebda.app';

export function storeZone() {
  const src = readFileSync(
    new URL('../../packages/shared/src/brand/index.ts', import.meta.url),
    'utf8'
  );
  const zone = /^const STORE_ZONE = '([a-z0-9.-]+)';$/m.exec(src)?.[1];
  if (!zone) throw new Error('STORE_ZONE not found in packages/shared/src/brand/index.ts');
  return zone;
}

/** `https://<slug>.<zone>` for an ordinary slug (a slug reserved on the zone stays on the old address and is not for these scripts). */
export const storeAddress = (slug, zoneFlag) =>
  `https://${slug}.${zoneFlag === 'true' ? storeZone() : OLD_ZONE}`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const slug = process.argv[2] ?? '';
  if (!/^[a-z0-9-]+$/.test(slug)) {
    console.error(`store-zone: bad slug "${slug}"`);
    process.exit(1);
  }
  console.log(storeAddress(slug, process.env.EBDA_STORE_ZONE_ENABLED));
}
