// Rewrites tests/unit/design-scale.baseline.json from the current sources. Only run it after REMOVING deviations.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countByFile, scanRepo } from './design-scale.mjs';

const root = join(fileURLToPath(import.meta.url), '../../..');
writeFileSync(join(root, 'tests/unit/design-scale.baseline.json'), `${JSON.stringify(countByFile(scanRepo(root)), null, 2)}\n`);
