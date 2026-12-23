/**
 * AI-REVIEW-IMPORTS-1222: the reviewer saw only the diff, so it reported a name as "not imported" when the import stood outside the diff
 * (#1799, three times). It now also gets the import statements of every changed source file at the PR head, as data: read from the
 * fetched ref with git, parsed, never checked out or run.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs script, no type declarations
import { buildImportBlock, importStatements, MAX_BYTES } from '../../.github/ai-review/imports.mjs';

const ROOT = path.resolve(__dirname, '../..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');
const names = (source: string, file = 'a.tsx') =>
  (importStatements(ts, file, source) as string[]).join('\n');
const block = (files: Record<string, string>, max?: number) =>
  buildImportBlock(
    ts,
    Object.keys(files),
    (f: string) => files[f],
    max ?? (MAX_BYTES as number)
  ) as string;
const rows = (out: string) =>
  out
    .trimEnd()
    .split('\n')
    .slice(1)
    .map(l => JSON.parse(l));

describe('the import list the reviewer is given', () => {
  it('has an import that stands below other code, far from any hunk (the #1799 shape)', () => {
    const src = [
      "'use client';",
      "import { a } from './a';",
      "type T = 'x' | 'y';",
      "import { sanitizeReturnTo, returnToShowing } from '../lib/return-to';",
      'export default function P() { return <p>returnToShowing</p>; }',
    ].join('\n');
    expect(names(src)).toContain('returnToShowing');
  });

  it('has every name of an import written over several lines, and default, namespace, type and require forms', () => {
    const src =
      "import D, {\n  one, // why\n  two as three,\n} from './m';\nimport * as ns from './n';\nimport type { K } from './k';\nimport fs = require('node:fs');\n";
    const out = names(src, 'a.ts');
    for (const n of ['D', 'one', 'two as three', 'ns', 'type { K }', 'fs = require'])
      expect(out, n).toContain(n);
    expect(out).not.toContain('why');
  });

  it('does not list a name that only a comment, a string, a template or a re-export mentions', () => {
    const src = [
      "// import { ghost } from './g';",
      "/*\nimport { ghost } from './g';\n*/",
      'const s = "import { ghost } from \'./g\';";',
      "const t = `\nimport { ghost } from './g';\n`;",
      "export { ghost } from './g';",
      "import { real } from './r';",
    ].join('\n');
    expect(names(src, 'a.ts')).toBe("import { real } from './r';");
  });

  it('one JSON object per line: a path or an import cannot add a line of its own to the input', () => {
    const file = 'src/a\ndiff --git b\u2028"}.ts';
    const out = block({ [file]: "import x from 'q\\n\"]}\\u2028';\nimport y from 'z\u2028w';\n" });
    const lines = out.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(out).not.toMatch(/[\u2028\u2029\u0085]/);
    expect(lines.some(l => l.startsWith('diff --git'))).toBe(false);
    expect(rows(out)[0].file).toBe(file);
  });

  it('reads source files only, and says so when one cannot be read', () => {
    const out = buildImportBlock(ts, ['a.ts', 'b.md', 'gone.js'], (f: string) => {
      if (f === 'gone.js') throw new Error('no blob');
      return "import a from 'a';";
    }) as string;
    expect(rows(out)).toEqual([
      { file: 'a.ts', imports: ["import a from 'a';"] },
      { file: 'gone.js', unreadable: true },
    ]);
  });

  it('says "cut" when the size cap leaves files out, and stays under the cap', () => {
    const files = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`f${i}.ts`, "import { a } from './a';"])
    );
    const out = block(files, 1000);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(1000);
    const last = rows(out).at(-1);
    expect(last.cut).toBe(true);
    expect(last.filesNotListed).toBe(50 - (rows(out).length - 1));
  });

  it('the CLI reads the changed files at the head ref with git, without checking it out', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-imports-'));
    try {
      const git = (...a: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], {
          cwd: dir,
          encoding: 'utf8',
        });
      git('init', '-q', '-b', 'main');
      mkdirSync(path.join(dir, 'app/[id]'), { recursive: true });
      writeFileSync(path.join(dir, 'app/[id]/page.tsx'), "import { kept } from './k';\n");
      git('add', '.');
      git('commit', '-qm', 'base');
      git('checkout', '-qb', 'pr');
      writeFileSync(path.join(dir, 'app/[id]/page.tsx'), "import { kept } from './k';\nkept();\n");
      git('commit', '-qam', 'change');
      git('checkout', '-q', 'main');
      const out = execFileSync(
        'node',
        [path.join(ROOT, '.github/ai-review/imports.mjs'), 'main...pr', 'pr'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, TS_DIR: ROOT } }
      );
      expect(rows(out)).toEqual([
        { file: 'app/[id]/page.tsx', imports: ["import { kept } from './k';"] },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // git's own error text repeats the path as it is. A line that starts with "::" in a job log is a command to the runner.
  it('lets no file name reach the job log when git cannot read it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-imports-'));
    try {
      const git = (...a: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], {
          cwd: dir,
          encoding: 'utf8',
        });
      git('init', '-q', '-b', 'main');
      git('commit', '-qm', 'base', '--allow-empty');
      git('checkout', '-qb', 'pr');
      // a gitlink: listed by the diff, and there is no blob to read
      const file = 'a\n::set-output name=size_stamped::true\n.ts';
      git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},${file}`);
      git('commit', '-qm', 'change');
      const run = spawnSync(
        'node',
        [path.join(ROOT, '.github/ai-review/imports.mjs'), 'main...pr', 'pr'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, TS_DIR: ROOT } }
      );
      expect(run.status).toBe(0);
      expect(run.stderr.split('\n').filter(l => l.startsWith('::'))).toEqual([]);
      expect(rows(run.stdout)).toEqual([{ file, unreadable: true }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the workflow and the prompt', () => {
  const wf = read('.github/workflows/ai-review.yml');
  const step = (name: string, next: string) =>
    wf.slice(wf.indexOf(`- name: ${name}`), wf.indexOf(`- name: ${next}`));
  const build = step('Build the diff', 'Review the diff');
  const review = step('Review the diff', 'Post findings and gate');

  it('builds the list after the 400 KB check on the diff alone, in a step with no Claude secret', () => {
    expect(build).toContain('wc -c < pr.diff');
    expect(build.indexOf('.github/ai-review/imports.mjs')).toBeGreaterThan(
      build.indexOf('size-stamp.mjs')
    );
    expect(build).toContain('cat imports.txt pr.diff > review-input.txt');
    expect(build).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(review).toContain('< review-input.txt >');
  });

  it('pins the parser and installs it without package scripts', () => {
    expect(wf).toMatch(/npm install [^\n]*--ignore-scripts typescript@\d+\.\d+\.\d+\n/);
  });

  it('the prompt says what the list is, that a listed name is in scope, and that a name in neither place stays a finding', () => {
    const prompt = read('.github/ai-review/prompt.md').replace(/\s+/g, ' ');
    expect(prompt).toContain('before the first `diff --git` line');
    expect(prompt).toContain('is in scope in that file');
    expect(prompt).toContain('neither in that list nor in the diff');
  });
});
