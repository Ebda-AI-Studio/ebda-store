/**
 * Ruling AI-REVIEW-REPAIR-1: a review that cannot be READ is not a review that found something.
 *
 * These tests run the real repair.mjs CLI the workflow runs, with the real files it reads, and check the three
 * promises the ruling makes: it repairs only when the answer is unreadable, it never lets the repair change the
 * finding, and an unreadable repair is still a failure. The last case pins the verdict description, so a red row
 * says "could not be completed" rather than leaving a maintainer to guess.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { verdict } from '../../.github/ai-review/target.mjs';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, '.github/ai-review/repair.mjs');
const scratch = mkdtempSync(path.join(tmpdir(), 'ai-review-repair-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let seq = 0;
const dir = () => {
  const d = path.join(scratch, `case-${++seq}`);
  mkdirSync(d, { recursive: true });
  return d;
};

/** Write the CLI envelope the review step leaves behind, and return the paths repair.mjs works with. */
function fixtures(modelText) {
  const d = dir();
  const out = path.join(d, 'claude-out.json');
  writeFileSync(out, JSON.stringify({ type: 'result', result: modelText }));
  return {
    d,
    env: {
      RUNNER_TEMP: d,
      CLAUDE_OUTPUT: out,
      REPAIR_OUTPUT: path.join(d, 'claude-repair.json'),
      GITHUB_OUTPUT: path.join(d, 'out.txt'),
      GITHUB_STEP_SUMMARY: path.join(d, 'summary.md'),
    },
  };
}

const run = (mode, env) => {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, mode], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status ?? 1, stdout: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};

const VALID = JSON.stringify({
  summary: 'nothing to report',
  findings: [{ file: 'a.ts', line: 3, severity: 'warning', category: 'style', comment: 'x' }],
});

describe('the repair pass (Ruling AI-REVIEW-REPAIR-1)', () => {
  it('does nothing when the first answer is already a valid contract', () => {
    const { env, d } = fixtures(VALID);
    const r = run('plan', env);
    expect(r.code).toBe(0);
    expect(readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('repair=no');
    expect(existsSync(path.join(d, 'repair-prompt.txt'))).toBe(false);
  });

  it('writes a repair prompt carrying the model its own answer and the contract, when the answer is prose', () => {
    const { env, d } = fixtures('I looked at the diff and it seems fine to me.');
    const r = run('plan', env);
    expect(r.code).toBe(0);
    expect(readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('repair=yes');
    const prompt = readFileSync(path.join(d, 'repair-prompt.txt'), 'utf8');
    expect(prompt).toContain('I looked at the diff and it seems fine to me.');
    expect(prompt).toContain('"findings"');
    expect(prompt).toContain('do not re-analyse the diff');
  });

  it('adopts a repaired answer that says the same thing as the first one', () => {
    const first = '{"summary":"x","findings":[{"file":"a.ts","line":3,"severity":"critical","category":"money","comment":"drops a guard"}';
    const { env } = fixtures(first);
    expect(run('plan', env).code).toBe(0);
    // the repair answers with the same single finding, now as valid JSON
    writeFileSync(
      env.REPAIR_OUTPUT,
      JSON.stringify({
        result: JSON.stringify({
          summary: 'x',
          findings: [
            { file: 'a.ts', line: 3, severity: 'critical', category: 'money', comment: 'drops a guard' },
          ],
        }),
      })
    );
    const r = run('adopt', env);
    expect(r.code).toBe(0);
    expect(readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('repaired=yes');
    const adopted = JSON.parse(JSON.parse(readFileSync(env.CLAUDE_OUTPUT, 'utf8')).result);
    expect(adopted.findings).toHaveLength(1);
    expect(adopted.findings[0].severity).toBe('critical');
  });

  it('fails when the repair changes the finding - a verdict that moves is not a verdict', () => {
    const first = '{"summary":"x","findings":[{"file":"a.ts","line":3,"severity":"warning","category":"style","comment":"x"}';
    const { env } = fixtures(first);
    expect(run('plan', env).code).toBe(0);
    writeFileSync(
      env.REPAIR_OUTPUT,
      JSON.stringify({
        result: JSON.stringify({
          summary: 'x',
          findings: [
            { file: 'a.ts', line: 3, severity: 'critical', category: 'style', comment: 'x' },
          ],
        }),
      })
    );
    const r = run('adopt', env);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('changed the findings');
    expect(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8')).toContain('not a finding about the code');
  });

  it('fails when the repair answer is unreadable too, and says so in the summary', () => {
    const { env } = fixtures('no json at all');
    expect(run('plan', env).code).toBe(0);
    writeFileSync(env.REPAIR_OUTPUT, JSON.stringify({ result: 'still prose' }));
    const r = run('adopt', env);
    expect(r.code).toBe(1);
    expect(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8')).toContain('could not be completed');
  });

  it('the verdict description tells "could not be completed" apart from a real finding', () => {
    const base = { mode: 'review', reason: 'review this head', classify: 'success', risky: 'true' };
    expect(
      verdict({ ...base, review: 'failure', reviewReason: 'incomplete: the model did not answer' }).description
    ).toContain('review could not be completed (the model did not answer)');
    expect(verdict({ ...base, review: 'failure', reviewReason: 'findings' }).description).toContain(
      'not passed'
    );
    expect(verdict({ ...base, review: 'failure' }).description).toContain('not passed');
  });
});
