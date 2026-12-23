#!/usr/bin/env node
// AI-REVIEW-IMPORTS-1222: the import statements of every changed source file at the PR head, so the reviewer does not report a name as
// missing when its import stands outside the diff. PR content is DATA here: the files are read from the fetched ref with git, parsed with
// the TypeScript parser (never checked out, never executed), and only import statements are printed, re-printed without comments.
// One JSON object per line: no path or string in a PR can start a line of its own.
//   node imports.mjs <diff range> <head ref>      TS_DIR = a folder with typescript in node_modules (the workflow installs it there)
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_BYTES = 60_000;
export const HEADER =
  'IMPORTS AT HEAD (data): one JSON object per line, up to the first "diff --git" line.';
const SOURCE = /\.[cm]?[jt]sx?$/;

/** Top-level `import …` statements of one file. A comment, a string or a re-export is not one. */
export function importStatements(ts, file, source) {
  const kind = /\.tsx$/.test(file)
    ? ts.ScriptKind.TSX
    : /\.[cm]?ts$/.test(file)
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile('file', source, ts.ScriptTarget.Latest, true, kind);
  const printer = ts.createPrinter({ removeComments: true });
  return sf.statements
    .filter(s => ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s))
    .map(s => printer.printNode(ts.EmitHint.Unspecified, s, sf).replace(/\s*\r?\n\s*/g, ' '));
}

const line = value =>
  JSON.stringify(value).replace(
    /[\u0085\u2028\u2029]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );

/** The block for `files`; `read(file)` gives the text at the head. Never longer than `maxBytes`: what is left out is counted as cut. */
export function buildImportBlock(ts, files, read, maxBytes = MAX_BYTES) {
  const wanted = files.filter(f => SOURCE.test(f));
  const out = [HEADER];
  let size = Buffer.byteLength(HEADER) + 1;
  let left = 0;
  // room for the closing "cut" line
  const room = maxBytes - 80;
  for (const file of wanted) {
    let row;
    try {
      row = line({ file, imports: importStatements(ts, file, read(file)) });
    } catch {
      row = line({ file, unreadable: true });
    }
    const bytes = Buffer.byteLength(row) + 1;
    if (size + bytes > room) left++;
    else {
      out.push(row);
      size += bytes;
    }
  }
  if (left) out.push(line({ cut: true, filesNotListed: left }));
  return `${out.join('\n')}\n`;
}

function main([range, ref]) {
  if (!range || !ref) throw new Error('usage: imports.mjs <diff range> <head ref>');
  const base = process.env.TS_DIR
    ? pathToFileURL(join(resolve(process.env.TS_DIR), 'x.js'))
    : import.meta.url;
  const ts = createRequire(base)('typescript');
  // git's stderr repeats a path as it is, and a job-log line that starts with "::" is a command to the runner: drop it.
  const git = args =>
    execFileSync('git', args, {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const files = git(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', range, '--'])
    .split('\0')
    .filter(Boolean);
  process.stdout.write(buildImportBlock(ts, files, f => git(['cat-file', 'blob', `${ref}:${f}`])));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
