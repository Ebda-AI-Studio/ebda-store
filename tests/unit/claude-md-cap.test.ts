/**
 * Constitution rule 3 [D01-006] / register row "Canon in the instruction layers": every always-loaded instruction file has a HARD byte
 * cap, enforced by a script. The Mac Stop hook (always-loaded-cap.sh) only reports; this is the blocking half, in CI: the unit job fails
 * when CLAUDE.md or AGENTS.md grows past 16,384 bytes. Long text belongs in an on-demand doc (docs/agent/store-detail.md).
 * Before this gate CLAUDE.md was 44,192 B (2.7x the cap) and nothing failed.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const CAP = 16_384;

describe('always-loaded instruction files stay under the byte cap', () => {
  for (const f of ['CLAUDE.md', 'AGENTS.md']) {
    it(`${f} is at most ${CAP} bytes`, () => {
      const p = join(ROOT, f);
      if (!existsSync(p)) return; // a repo without the file is fine
      expect(statSync(p).size).toBeLessThanOrEqual(CAP);
    });
  }

  it('CLAUDE.md points to the canon and to the on-demand detail doc', () => {
    const t = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
    expect(t).toContain('EBDA-CANON.md');
    expect(t).toContain('docs/agent/store-detail.md');
    expect(existsSync(join(ROOT, 'docs/agent/store-detail.md'))).toBe(true);
  });
});
