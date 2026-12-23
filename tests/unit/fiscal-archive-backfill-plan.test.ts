import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs script
import * as dryRun from '../../scripts/ops/fiscal-archive-backfill-dry-run.mjs';

const { plan, hasManifest, DIRECTORY_SQL } = dryRun;

/** What `execFile` rejects with: the message repeats the command line, the reason is on stderr. */
const failure = (stderr: string) => async () => {
  throw Object.assign(new Error('Command failed: npx wrangler r2 object get'), {
    stderr,
    stdout: '',
  });
};

describe('fiscal archive backfill dry run: only a missing manifest counts as "not archived"', () => {
  it('a manifest that can be read is archived, and the call is a read', async () => {
    const calls: string[][] = [];
    const ok = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: '{}', stderr: '' };
    };
    expect(await hasManifest('s1', true, undefined, ok)).toBe(true);
    expect(calls).toEqual([
      [
        'wrangler',
        'r2',
        'object',
        'get',
        'ebda-private/fiscal-archive/v1/manifests/s1.json',
        '--remote',
        '--pipe',
      ],
    ]);
  });

  it('a key that does not exist is not archived', async () => {
    const missing = failure('X [ERROR] The specified key does not exist.');
    expect(await hasManifest('s1', true, undefined, missing)).toBe(false);
  });

  it.each([
    ['no login', 'X [ERROR] Authentication error [code: 10000]'],
    ['no network', 'X [ERROR] fetch failed'],
    ['wrong bucket', 'X [ERROR] The specified bucket does not exist. [code: 10006]'],
    ['no reason given', ''],
  ])('%s stops the run instead of reporting missing receipts', async (_name, stderr) => {
    await expect(hasManifest('s1', true, undefined, failure(stderr))).rejects.toThrow(
      /s1.*could not be read/
    );
  });
});

describe('fiscal archive backfill dry run (read-only)', () => {
  it('lists only retired DO stores without a manifest, and its SQL is a SELECT', () => {
    expect(DIRECTORY_SQL).toMatch(/^SELECT /);
    expect(DIRECTORY_SQL).not.toMatch(/\b(UPDATE|DELETE|INSERT|DROP)\b/i);
    const p = plan([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['b']);
    expect(p).toMatchObject({ total: 3, archived: 1 });
    expect(p.todo.map((s: { id: string }) => s.id)).toEqual(['a', 'c']);
  });
});
