import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Ruling CI-8: the runtime scope and effects are checked in apps/api/workers-do/ci-erasure-scope.test.ts.
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/api/src');
const runbook = fs.readFileSync(path.resolve(api, '../../../docs/runbooks/cutover-cf.md'), 'utf8');

describe('cutover: store-scoped CI erasure', () => {
  it('the runbook checklist names lib/ci/erase.ts', () => {
    expect(runbook).toContain('apps/api/src/lib/ci/erase.ts');
    expect(runbook).toMatch(/NOT `ciSurface\.eraseSubject`/);
  });
});
