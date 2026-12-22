/**
 * Retro-1222 item 11: push fan-out. Every workflow with a `pull_request` trigger starts a run on every push to a PR, so
 * the count is a budget. The ceiling is a ratchet: it may go down (merge or path-filter a workflow, then lower it), never
 * up without a ruling. Every PR workflow cancels its own superseded runs (a concurrency group with cancel-in-progress).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const DIR = path.resolve(__dirname, '../../.github/workflows');

/** Ratchet: workflows with a pull_request trigger. Target is 4; today is 9. Lower it when one is merged or filtered. */
const PR_WORKFLOW_CEILING = 9;

/** PR workflows that may skip cancel-in-progress, with the reason. */
const NO_CANCEL: Record<string, string> = {
  // #1713's design: a two-minute echo, skipped on a draft. ai-review.yml ignores only a `skipped` announcement, so a
  // cancelled one would still start its target job, for a head that was already replaced.
  'ai-review-request.yml':
    'cancelling it would hand ai-review.yml an announcement it does not ignore',
};

type Wf = {
  on?: unknown;
  true?: unknown;
  concurrency?: string | { group?: string; 'cancel-in-progress'?: unknown };
};

const prWorkflows = readdirSync(DIR)
  .filter(f => f.endsWith('.yml'))
  .map(f => ({ file: f, doc: yaml.load(readFileSync(path.join(DIR, f), 'utf8')) as Wf }))
  .filter(({ doc }) => {
    // YAML 1.1 reads a bare `on:` key as boolean true
    const on = (doc.on ?? doc.true ?? {}) as string | string[] | Record<string, unknown>;
    const keys = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
    return keys.includes('pull_request');
  });

describe('ci fan-out budget', () => {
  it('the number of workflows a PR push starts equals the ratchet (lower it when one is merged or filtered)', () => {
    expect(
      prWorkflows.map(w => w.file),
      'a new pull_request workflow needs a ruling, or merge it into an existing one'
    ).toHaveLength(PR_WORKFLOW_CEILING);
  });

  it('every PR workflow cancels its superseded runs', () => {
    const offenders = prWorkflows
      .filter(({ file, doc }) => {
        if (NO_CANCEL[file]) return false;
        const c = doc.concurrency;
        return !(
          c &&
          typeof c === 'object' &&
          c.group &&
          c['cancel-in-progress'] !== undefined &&
          c['cancel-in-progress'] !== false
        );
      })
      .map(w => w.file);
    expect(offenders).toEqual([]);
  });

  it('an exemption is only kept while the workflow still has a pull_request trigger', () => {
    const files = new Set(prWorkflows.map(w => w.file));
    expect(Object.keys(NO_CANCEL).filter(f => !files.has(f))).toEqual([]);
  });
});
