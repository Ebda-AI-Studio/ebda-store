/** Canon D07-014 / D09-058: every npm manifest, Dockerfile directory and the workflows are covered by .github/dependabot.yml, weekly, npm + actions grouped. */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

type Entry = { eco: string; dirs: string[]; interval: string; grouped: boolean };
const ROOT = join(__dirname, '..', '..');

/** parser for the dependabot.yml subset we write (no yaml dependency): one entry per `- package-ecosystem:` */
export function parse(text: string): Entry[] {
  const clean = text
    .split('\n')
    .filter(l => !l.trim().startsWith('#'))
    .join('\n');
  return clean
    .split(/^\s*- package-ecosystem:/m)
    .slice(1)
    .map(blk => {
      const eco = /^\s*['"]?([\w-]+)['"]?/.exec(blk)?.[1] ?? '';
      const dirs: string[] = [];
      const one = /^\s*directory:\s*['"]?([^'"\s]+)/m.exec(blk);
      if (one?.[1]) dirs.push(one[1]);
      const many = /^\s*directories:\s*\n((?:\s+- .+\n?)+)/m.exec(blk);
      for (const m of (many?.[1] ?? '').matchAll(/-\s*['"]?([^'"\s]+)/g)) if (m[1]) dirs.push(m[1]);
      return {
        eco,
        dirs,
        interval: /interval:\s*['"]?(\w+)/.exec(blk)?.[1] ?? '',
        grouped: /^\s*groups:/m.test(blk),
      };
    });
}

/** A `directories` entry covers a directory when equal, or when it is a one-level glob (`/apps/*`) and the directory is directly under it. */
const covers = (pattern: string, dir: string) =>
  pattern === dir ||
  (pattern.endsWith('/*') && dirname(dir) === pattern.slice(0, -2) && dir !== pattern.slice(0, -2));

/** Not covered on purpose (documented in dependabot.yml). */
const EXEMPT = [/^\/spikes\//, /^\/packages\/shared\/src\/foundation$/];

const dirOf = (p: string) => '/' + (dirname(p) === '.' ? '' : dirname(p));
export function present(files: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const f of files) {
    if (/(^|\/)package\.json$/.test(f)) out.push(['npm', dirOf(f)]);
    else if (/(^|\/)Dockerfile(\.[\w-]+)?$/.test(f)) out.push(['docker', dirOf(f)]);
  }
  if (files.some(f => /^\.github\/workflows\/.+\.ya?ml$/.test(f)))
    out.push(['github-actions', '/']);
  return out.filter(([, d]) => !EXEMPT.some(r => r.test(d)));
}
export const missing = (entries: Entry[], files: string[]) =>
  present(files)
    .filter(([eco, dir]) => !entries.some(e => e.eco === eco && e.dirs.some(p => covers(p, dir))))
    .map(([e, d]) => `${e} ${d}`);

const tracked = execFileSync('git', ['ls-files'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter(Boolean);

describe('dependabot coverage (D07-014, D09-058)', () => {
  const entries = parse(readFileSync(join(ROOT, '.github/dependabot.yml'), 'utf8'));
  it('has npm, docker and github-actions entries', () => {
    expect(entries.map(e => e.eco)).toEqual(
      expect.arrayContaining(['npm', 'docker', 'github-actions'])
    );
  });
  it('every ecosystem and directory present in the repo is covered', () => {
    expect(missing(entries, tracked)).toEqual([]);
  });
  it('every entry is weekly; npm and actions are grouped; majors are ignored for npm', () => {
    for (const e of entries) expect(e.interval, e.eco).toBe('weekly');
    for (const e of entries.filter(x => ['npm', 'github-actions'].includes(x.eco)))
      expect(e.grouped, e.eco).toBe(true);
    expect(readFileSync(join(ROOT, '.github/dependabot.yml'), 'utf8')).toContain(
      'version-update:semver-major'
    );
  });
  it('the checker can say no: an uncovered manifest or Dockerfile is reported', () => {
    expect(missing(entries, ['new/pkg/package.json'])).toEqual(['npm /new/pkg']);
    expect(missing(entries, ['svc/Dockerfile'])).toEqual(['docker /svc']);
    expect(missing([], ['.github/workflows/ci.yml'])).toEqual(['github-actions /']);
    expect(
      missing(entries, ['apps/x/package.json', 'package.json', '.github/workflows/ci.yml'])
    ).toEqual([]);
    expect(missing(entries, ['spikes/a/package.json'])).toEqual([]);
  });
});
