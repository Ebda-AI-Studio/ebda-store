/**
 * Regenerates src/i18n/route-namespaces.generated.ts: which text namespaces each admin route needs.
 *   npm run gen:i18n-routes -w apps/admin
 * Run it after a route starts using a text namespace it did not use before. The test
 * tests/unit/admin-i18n-route-namespaces.test.ts fails (and names the route) when the committed file misses one.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyse, renderGenerated } from './i18n-route-namespaces';

const root = join(__dirname, '..');
const out = join(root, 'src/i18n/route-namespaces.generated.ts');
const result = analyse(root);
writeFileSync(out, renderGenerated(result));
console.log(
  `wrote ${Object.keys(result.routes).length} routes, ${result.core.length} core namespaces -> ${out}`
);
