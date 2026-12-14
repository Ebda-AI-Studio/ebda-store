import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseVerdict } from '../../.github/ai-review/verdict.mjs';

// The text the API-credit model actually returned on #1444 (run 49233457545): tool-call markup, no verdict.
const TOOL_MARKUP =
  '<invoke_name>Bash</invoke_name>\n<parameter name="command">cd /home/runner/work/ebda-store/ebda-store && ls ...</parameter>';
const GOOD = { summary: 'ok', findings: [] };
const wf = readFileSync('.github/workflows/ai-review.yml', 'utf8');

describe('ai-review verdict contract', () => {
  it('tool-call markup is rejected (the gate fails closed on it, the loop retries)', () => {
    expect(parseVerdict({ result: TOOL_MARKUP }).ok).toBe(false);
    expect(parseVerdict({ result: '' }).ok).toBe(false);
    expect(parseVerdict({ result: '{"summary":"x"}' }).ok).toBe(false);
  });
  it('structured_output is the verdict; fenced or prose-wrapped JSON text still works', () => {
    expect(parseVerdict({ structured_output: GOOD, result: TOOL_MARKUP })).toMatchObject({ ok: true, verdict: GOOD });
    expect(parseVerdict({ result: '```json\n' + JSON.stringify(GOOD) + '\n```' }).ok).toBe(true);
    expect(parseVerdict({ result: 'Here: ' + JSON.stringify(GOOD) }).ok).toBe(true);
  });
  it('a bare findings array with no summary is not a clean pass (text or structured)', () => {
    expect(parseVerdict({ result: '{"findings":[]}' }).ok).toBe(false);
    expect(parseVerdict({ structured_output: { findings: [] } }).ok).toBe(false);
    expect(parseVerdict({ result: '{"summary":"  ","findings":[]}' }).ok).toBe(false);
  });
  it('is_error from the CLI is a failed attempt even with a verdict-shaped body', () => {
    expect(parseVerdict({ is_error: true, structured_output: GOOD }).ok).toBe(false);
    expect(parseVerdict({ is_error: true, result: JSON.stringify(GOOD) }).ok).toBe(false);
    expect(parseVerdict({ is_error: false, structured_output: GOOD }).ok).toBe(true);
  });
  it('the CLI is pinned to the version this contract was tested on', () => {
    expect(wf).toContain('@anthropic-ai/claude-code@2.1.346');
  });
  it('the retry-loop CLI exits 1 on the logged markup and 0 on a verdict', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verdict-'));
    try {
      const run = body => {
        const f = join(dir, 'out.json');
        writeFileSync(f, JSON.stringify(body));
        return spawnSync('node', ['.github/ai-review/verdict.mjs', f]).status;
      };
      expect(run({ result: TOOL_MARKUP })).toBe(1);
      expect(run({ structured_output: GOOD })).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('the workflow gives the model no tools, forces the schema, and retries an invalid verdict', () => {
    expect(wf).toContain('--tools ""');
    expect(wf).toContain('--json-schema "$schema"');
    expect(wf).toContain('node .github/ai-review/verdict.mjs "$CLAUDE_OUTPUT"');
    expect(wf).not.toContain("--disallowedTools '*'"); // it also blocked the structured-output call
    expect(wf).not.toMatch(/--max-turns 1\b/);
  });
  it('the schema file is valid JSON requiring summary + findings', () => {
    const s = JSON.parse(readFileSync('.github/ai-review/verdict.schema.json', 'utf8'));
    expect(s.required).toEqual(['summary', 'findings']);
  });
});
