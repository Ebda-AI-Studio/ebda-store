import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const fixturePath = fileURLToPath(
  new URL('../../scripts/ci/test-review-provenance.mjs', import.meta.url)
);

it('runs the complete offline provenance fixture suite', () => {
  const tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', fixturePath], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_TOKEN: '' },
    timeout: 20_000,
  });
  // execFileSync throws on nonzero exit; also reject empty or partially skipped fixture runs.
  const total = Number(tap.match(/^# tests (\d+)$/m)?.[1]);
  const passed = Number(tap.match(/^# pass (\d+)$/m)?.[1]);
  expect(total).toBeGreaterThan(0);
  expect(passed).toBe(total);
});
