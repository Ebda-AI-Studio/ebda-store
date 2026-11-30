// Ruling SLOP-VENDORED-2: the REAL fetch path of the bump verifier (`fetchUpstream`) against a local bare git repo standing in for the foundation
// (no network). A tag on a commit that is not on the default branch, a missing tag, and a tag that moves between the two fetches must all turn the
// waiver off; a normal tag passes. The exemption is judged once per CLI run. @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  chmodSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  fetchUpstream,
  verifyBump,
  expectedVendored,
  vendoredExemption,
  scan,
} from '../../.github/pr-quality/slop-guard.mjs';

const tmps: string[] = [];
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop()!, { recursive: true, force: true });
});
const mk = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  tmps.push(d);
  return d;
};
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: ENV }).trim();
const DIR = 'packages/shared/src/foundation';
const PARITY = 'tests/unit/foundation-parity.test.ts';

/** bare "foundation": main has v0.1.0; branch `side` has one more commit tagged v0.2.0 (never merged into main) */
function foundation() {
  const work = mk('pq-fw-work-');
  const bare = mk('pq-fw-bare-');
  git(work, 'init', '-q', '-b', 'main');
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), text);
  };
  put(
    'packages/foundation/package.json',
    JSON.stringify({
      name: '@ebda/foundation',
      version: '0.1.0',
      exports: { '.': './src/index.ts' },
    })
  );
  put('packages/foundation/src/index.ts', 'export const A = 1;\n');
  put('parity/foundation-parity.test.ts', '// parity\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'one');
  git(work, 'tag', 'v0.1.0');
  const main = git(work, 'rev-parse', 'HEAD');
  git(work, 'checkout', '-q', '-b', 'side');
  put('packages/foundation/src/index.ts', 'export const A = 2;\n');
  git(work, 'commit', '-qam', 'unmerged');
  git(work, 'tag', 'v0.2.0');
  const side = git(work, 'rev-parse', 'HEAD');
  git(work, 'checkout', '-q', 'main');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'push', '-q', bare, 'main', 'side', 'v0.1.0', 'v0.2.0');
  return { bare, main, side };
}
const opts = (bare: string, extra = {}) => ({
  remote: bare,
  protocol: 'file',
  cache: new Map(),
  ...extra,
});

// a lock that matches the fixture foundation at `tag`, built with the module's own expectedVendored so only the fetch-path facts differ between tests
function lockFor(up, tag: string) {
  const lock = { tag, commit: up.commit, dir: DIR, parity: PARITY, files: {} };
  lock.files = Object.fromEntries(expectedVendored(up, lock));
  return lock;
}
function verifyAgainst(bare: string, tag: string, extra = {}) {
  const real = fetchUpstream('v0.1.0', opts(bare)); // a good lock body to start from (its commit is main's)
  const base = mk('pq-fw-base-');
  const pr = mk('pq-fw-pr-');
  const baseLock = { ...lockFor(real, 'v0.1.0'), tag: 'v0.0.9', commit: '0'.repeat(40) };
  const lock = { ...lockFor(real, tag) };
  let up;
  try {
    up = fetchUpstream(tag, opts(bare));
    Object.assign(lock, lockFor(up, tag));
  } catch {
    /* the lock keeps main's commit; the verify below fails on the fetch itself */
  }
  writeFileSync(join(base, 'foundation.lock.json'), JSON.stringify(baseLock));
  writeFileSync(join(pr, 'foundation.lock.json'), JSON.stringify(lock));
  return verifyBump(
    join(base, 'foundation.lock.json'),
    join(pr, 'foundation.lock.json'),
    (t: string) => fetchUpstream(t, opts(bare, extra))
  );
}

describe('fetchUpstream against a local bare foundation (the real fetch path)', () => {
  it('a normal tag on main: commit, reachability and file bytes come back; verifyBump passes', () => {
    const { bare, main } = foundation();
    const up = fetchUpstream('v0.1.0', opts(bare));
    expect(up.commit).toBe(main);
    expect(up.onDefaultBranch).toBe(true);
    expect(up.files.get('packages/foundation/src/index.ts')!.toString()).toBe(
      'export const A = 1;\n'
    );
    expect(verifyAgainst(bare, 'v0.1.0')).toMatchObject({ ok: true });
  });

  it('a tag on a commit that is NOT on the default branch: onDefaultBranch is false and the waiver is OFF', () => {
    const { bare, side } = foundation();
    const up = fetchUpstream('v0.2.0', opts(bare));
    expect(up.commit).toBe(side);
    expect(up.onDefaultBranch).toBe(false);
    const r = verifyAgainst(bare, 'v0.2.0');
    expect(r.ok).toBe(false);
    expect(r.why).toContain('not reachable from the foundation main branch');
  });

  it('a tag that does not exist: NO_TAG, and the waiver is OFF with the "does not exist" reason', () => {
    const { bare } = foundation();
    expect(() => fetchUpstream('v9.9.9', opts(bare))).toThrow(/not found/);
    try {
      fetchUpstream('v9.9.9', opts(bare));
    } catch (e) {
      expect(e.code).toBe('NO_TAG');
    }
    const r = verifyAgainst(bare, 'v9.9.9');
    expect(r.ok).toBe(false);
    expect(r.why).toContain('does not exist in the foundation repo');
  });

  it('a remote that cannot be read is a generic failure, never NO_TAG (and never cached)', () => {
    const cache = new Map();
    let err;
    try {
      fetchUpstream('v0.1.0', {
        remote: join(tmpdir(), 'pq-no-such-remote'),
        protocol: 'file',
        cache,
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.code).not.toBe('NO_TAG');
    expect(cache.size).toBe(0);
  });

  it('a tag that moves between the two fetches: refused, the waiver is OFF', () => {
    const { bare, side } = foundation();
    const moveTag = () => git(bare, 'tag', '-f', 'v0.1.0', side);
    expect(() => fetchUpstream('v0.1.0', opts(bare, { afterDataFetch: moveTag }))).toThrow(
      /tag moved between the two fetches/
    );
    const bare2 = foundation();
    const r = verifyAgainst(bare2.bare, 'v0.1.0', {
      afterDataFetch: () => git(bare2.bare, 'tag', '-f', 'v0.1.0', bare2.side),
    });
    expect(r.ok).toBe(false);
    expect(r.why).toContain('could not be reached or read');
  });

  it('a tag name that is not vX.Y.Z never reaches git', () => {
    const { bare } = foundation();
    for (const t of ['--upload-pack=x', 'v1.2', 'main', 'v1.2.3/../x'])
      expect(() => fetchUpstream(t, opts(bare))).toThrow(/not vX\.Y\.Z/);
  });
});

describe('the exemption is judged once per run', () => {
  const fixture = () => {
    const root = mk('pq-once-');
    writeFileSync(
      join(root, '.pr-quality.json'),
      JSON.stringify({
        roots: ['apps'],
        baseline: '.pr-quality-baseline.json',
        ruleExemptions: [
          {
            rule: 'unused-export',
            path: DIR,
            reason: 'vendored foundation, byte-pinned by foundation.lock.json',
            requires: PARITY,
          },
        ],
      })
    );
    writeFileSync(join(root, '.pr-quality-baseline.json'), JSON.stringify({ ids: [] }));
    mkdirSync(join(root, 'apps/x'), { recursive: true });
    writeFileSync(join(root, 'apps/x/a.ts'), 'export const A = 1;\nexport const B = A;\n');
    return root;
  };
  const lock = (tag: string) =>
    JSON.stringify({ tag, commit: 'a'.repeat(40), dir: DIR, parity: PARITY, files: {} });

  it('scan reuses a precomputed exemption and asks the foundation nothing', () => {
    const root = fixture();
    let calls = 0;
    const exemption = { dir: null, why: 'precomputed' };
    scan({
      root,
      config: JSON.parse(readFileSync(join(root, '.pr-quality.json'), 'utf8')),
      upstream: () => {
        calls++;
        throw new Error('must not be called');
      },
      exemption,
    });
    expect(calls).toBe(0);
  });

  it('the CLI runs one fetch attempt, not two, when the foundation hangs or fails (fail closed)', () => {
    const base = fixture();
    const pr = fixture();
    writeFileSync(join(base, 'foundation.lock.json'), lock('v0.4.4'));
    writeFileSync(join(pr, 'foundation.lock.json'), lock('v0.4.5'));
    mkdirSync(join(pr, 'tests/unit'), { recursive: true });
    writeFileSync(join(pr, PARITY), '// parity\n');
    mkdirSync(join(pr, DIR), { recursive: true });
    // a git shim that logs every fetch and fails it, standing in for a dead network
    const shim = mk('pq-shim-');
    const log = join(shim, 'fetch.log');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(shim, 'git'),
      `#!/bin/sh\ncase " $* " in *" fetch "*) echo fetch >> "${log}"; echo "fatal: unable to access" >&2; exit 128;; esac\nexec "${realGit}" "$@"\n`
    );
    chmodSync(join(shim, 'git'), 0o755);
    const guard = join(__dirname, '../../.github/pr-quality/slop-guard.mjs');
    const r = spawnSync(process.execPath, [guard, '--root', pr, '--base-root', base], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${shim}:${process.env.PATH}` },
    });
    expect(r.stderr).toMatch(/could not be reached or read/);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
