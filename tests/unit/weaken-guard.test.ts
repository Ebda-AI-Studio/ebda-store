/**
 * Register row 964: a deploy workflow may not lose its safety steps without the `deploy-change` label. The rule itself is tested in
 * ebda-foundation; here: the copy is unchanged, it understands THIS repo's deploy workflows, and the label job runs it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
// @ts-expect-error - plain .mjs script, no type declarations
import { weakened } from '../../scripts/ci/weaken-guard.mjs';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('weaken guard', () => {
  it('is the foundation file of v0.4.13, byte for byte', () => {
    expect(createHash('sha256').update(read('scripts/ci/weaken-guard.mjs')).digest('hex')).toBe(
      '0193d849ecff051b09d91911c824df1a52a4b161c0f98328c0664c3dc0a6b758'
    );
  });
  it.each(['web', 'api', 'admin', 'accounts'])(
    'cf-%s-deploy.yml: unchanged is fine; without the verify step, or with it ignored, it is reported',
    app => {
      const text = read(`.github/workflows/cf-${app}-deploy.yml`);
      expect(weakened(text, text)).toEqual([]);
      const verify = /^ {6}- name: Verify the live [\s\S]*?(?=^ {6}- |^ {2}\S|^$)/m;
      expect(text).toMatch(verify);
      expect(weakened(text, text.replace(verify, ''))).not.toEqual([]);
      const ignored = text.replace(
        /^( {6}- name: Verify the live .*)$/m,
        '$1\n        continue-on-error: true'
      );
      expect(weakened(text, ignored)).not.toEqual([]);
    }
  );
  it('the label job runs it with the PR labels and cannot pass over its answer', () => {
    const wf = yaml.load(read('.github/workflows/deploy-change-label.yml')) as any;
    const step = wf.jobs['deploy-label'].steps.find((s: any) =>
      String(s.run).includes('weaken-guard.mjs')
    );
    expect(step.run).toBe('node scripts/ci/weaken-guard.mjs --base "$BASE_SHA" --labels "$LABELS"');
    expect(step.env.LABELS).toContain('labels');
    expect(step['continue-on-error']).toBeUndefined();
  });
});
