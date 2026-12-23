/**
 * The all-tier defence record can only be made with a migrated database, so it has its own workflow, started by hand.
 * This pins what makes it safe to start: no trigger but a manual one, no input that names other code, read-only token,
 * and the full `--write --tier=all` run (a partial tier would drop rows from the committed record).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const yml = readFileSync(
  path.resolve(__dirname, '../../.github/workflows/defence-mutation-record.yml'),
  'utf8'
);

describe('defence mutation record workflow', () => {
  it('starts only by hand, with no input', () => {
    expect(yml).toMatch(/^on:\n {2}workflow_dispatch:\npermissions:\n {2}contents: read\n/m);
  });

  it('writes the record from every tier and hands it back', () => {
    expect(yml).toContain('node scripts/defence-mutation-record.mjs --write --tier=all');
    expect(yml).toContain('path: docs/security/defence-mutation-record.md');
    expect(yml).not.toMatch(/git (commit|push)/);
  });

  it('drops the old record first, so a run that dies early uploads nothing', () => {
    const drop = yml.indexOf('rm docs/security/defence-mutation-record.md');
    expect(drop).toBeGreaterThan(-1);
    expect(drop).toBeLessThan(yml.indexOf('- name: Install dependencies'));
  });
});
