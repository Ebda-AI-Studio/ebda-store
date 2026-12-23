/**
 * Retro-1222 item 3: a flaky test is quarantined with an owner and an expiry, never ignored for good. The list lives in
 * scripts/ci/flake-quarantine.json; scripts/ci/flake-retry.mjs records pass-on-retry events.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error - plain .mjs scripts, no type declarations
import {
  loadQuarantine,
  quarantinedFiles,
  MAX_QUARANTINE_DAYS,
} from '../../scripts/ci/flake-quarantine.mjs';
// @ts-expect-error - plain .mjs scripts, no type declarations
import { failedFiles, decide, ledgerLine } from '../../scripts/ci/flake-retry.mjs';

const ROOT = path.resolve(__dirname, '../..');
type Entry = { file: string; owner: string; reason: string; added: string; expires: string };
const DAY = 86_400_000;

describe('flake quarantine list', () => {
  const entries = loadQuarantine() as Entry[];

  it('every entry has an existing file, an owner, a reason and an expiry within 30 days of being added', () => {
    for (const e of entries) {
      expect(existsSync(path.join(ROOT, e.file)), `${e.file} does not exist`).toBe(true);
      expect(e.owner, `${e.file}: owner`).toMatch(/\S/);
      expect(e.reason, `${e.file}: reason`).toMatch(/\S/);
      const span = (Date.parse(e.expires) - Date.parse(e.added)) / DAY;
      expect(
        span,
        `${e.file}: expiry must be within ${MAX_QUARANTINE_DAYS} days of added`
      ).toBeLessThanOrEqual(MAX_QUARANTINE_DAYS);
      expect(span).toBeGreaterThan(0);
    }
  });

  it('no entry is expired: fix the test or re-judge it with a new expiry', () => {
    const today = new Date();
    const expired = entries
      .filter(e => new Date(`${e.expires}T23:59:59Z`) < today)
      .map(e => e.file);
    expect(expired).toEqual([]);
  });

  it('an expired entry is no longer excluded, so its test runs (and fails) again', () => {
    const e: Entry = {
      file: 'a.test.ts',
      owner: 'x',
      reason: 'y',
      added: '2026-01-01',
      expires: '2026-01-31',
    };
    expect(quarantinedFiles(new Date('2026-01-15'), [e])).toEqual(['a.test.ts']);
    expect(quarantinedFiles(new Date('2026-02-02'), [e])).toEqual([]);
  });
});

describe('flake-retry', () => {
  it('reads the failed files from a vitest json report', () => {
    const report = {
      testResults: [
        { name: `${ROOT}/tests/unit/a.test.ts`, status: 'failed', assertionResults: [] },
        {
          name: `${ROOT}/tests/unit/b.test.ts`,
          status: 'passed',
          assertionResults: [{ status: 'passed' }],
        },
        {
          name: `${ROOT}/tests/unit/c.test.ts`,
          status: 'passed',
          assertionResults: [{ status: 'failed' }],
        },
      ],
    };
    expect(failedFiles(report, ROOT)).toEqual(['tests/unit/a.test.ts', 'tests/unit/c.test.ts']);
  });

  it('a pass on retry is a flake; the exit stays red unless --pass-on-retry, and a real failure stays red', () => {
    expect(decide({ firstCode: 1, retryCode: 0, passOnRetry: false })).toEqual({
      flaky: true,
      exit: 1,
    });
    expect(decide({ firstCode: 1, retryCode: 0, passOnRetry: true })).toEqual({
      flaky: true,
      exit: 0,
    });
    expect(decide({ firstCode: 1, retryCode: 1, passOnRetry: true })).toEqual({
      flaky: false,
      exit: 1,
    });
    expect(decide({ firstCode: 0, retryCode: 0, passOnRetry: true })).toEqual({
      flaky: false,
      exit: 0,
    });
  });

  it('writes one ledger line per flaky file with the sha and the date', () => {
    expect(JSON.parse(ledgerLine('a.test.ts', 'abc123', new Date('2026-12-22T10:00:00Z')))).toEqual(
      {
        file: 'a.test.ts',
        sha: 'abc123',
        date: '2026-12-22',
      }
    );
  });

  it('the pull request unit shard runs through the wrapper, so every flake leaves a ledger line', () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('node scripts/ci/flake-retry.mjs -- npx vitest related --run');
    expect(ci).toContain('node scripts/ci/flake-retry.mjs -- npx vitest run $UNIT_PATHS');
  });
});
