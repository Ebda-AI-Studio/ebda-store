/**
 * CODEQL-AFTER-MERGE-1222: CodeQL runs on `main` and weekly, not on pull requests. It replaces GitHub's default setup, so it keeps the
 * same languages, the default query suite and the categories the alerts are filed under.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const raw = readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
const wf = yaml.load(raw) as {
  on: Record<string, any>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  permissions: Record<string, string>;
  jobs: Record<string, Record<string, any>>;
};
const analyze = wf.jobs.analyze;

describe('codeql.yml', () => {
  it('runs on a push to main, weekly and by hand, never on a pull request or a merge group', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['push', 'schedule', 'workflow_dispatch']);
    expect(wf.on.push.branches).toEqual(['main']);
    expect(wf.on.schedule).toHaveLength(1);
  });

  // A scan takes about 25 minutes and merges land every few minutes: cancelling the RUNNING one would leave main unscanned for hours.
  // With `false`, GitHub keeps the running scan and the newest waiting one; an older waiting run is dropped.
  it('one group per branch: the running scan finishes, only a waiting one is replaced', () => {
    expect(wf.concurrency.group).toBe('codeql-${{ github.ref }}');
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
  });

  it('scans the languages of the default setup with the default queries, under the same categories', () => {
    expect(analyze.strategy.matrix.language).toEqual(['javascript-typescript', 'actions']);
    expect(analyze.strategy['fail-fast']).toBe(false);
    const init = analyze.steps.find((s: any) => /codeql-action\/init@/.test(s.uses ?? ''));
    expect(init.with).toEqual({ languages: '${{ matrix.language }}', 'build-mode': 'none' });
    const run = analyze.steps.find((s: any) => /codeql-action\/analyze@/.test(s.uses ?? ''));
    expect(run.with.category).toBe('/language:${{ matrix.language }}');
  });

  // While the default setup is still on, GitHub refuses this workflow's upload. A manual run can leave the upload out, to prove the
  // scan before the default setup is switched off. A push or a scheduled run has no input, so it always uploads.
  it('uploads on every push and scheduled run; only a manual run can scan without uploading', () => {
    expect(wf.on.workflow_dispatch.inputs.upload).toMatchObject({
      type: 'choice',
      options: ['always', 'never'],
      default: 'always',
    });
    const run = analyze.steps.find((s: any) => /codeql-action\/analyze@/.test(s.uses ?? ''));
    expect(run.with.upload).toBe("${{ inputs.upload || 'always' }}");
    expect(run.with['upload-database']).toBe("${{ inputs.upload != 'never' }}");
  });

  it('has least permissions, a pinned image and pinned actions', () => {
    expect(wf.permissions).toEqual({ contents: 'read' });
    expect(analyze.permissions).toEqual({ contents: 'read', 'security-events': 'write' });
    expect(analyze['runs-on']).toBe('${{ fromJSON(vars.EBDA_RUNS_ON || \'["ubuntu-24.04"]\') }}');
    for (const s of analyze.steps) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
  });
});
