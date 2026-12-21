import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const fixturePaths = [
  'test-review-provenance.mjs',
  'test-review-policy-github.mjs',
  'test-native-review-target.mjs',
].map(file => fileURLToPath(new URL('../../scripts/ci/' + file, import.meta.url)));

it('runs the complete offline provenance fixture suite', () => {
  const tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', ...fixturePaths], {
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
