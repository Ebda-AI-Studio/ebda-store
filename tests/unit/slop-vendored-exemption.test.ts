// Ruling SLOP-VENDORED-1: the slop guard waives ONLY the `unused-export` rule, for exactly the vendored foundation folder, and only while
// foundation.lock.json proves every vendored file byte-matches the tagged release and the parity test exists. Every other rule still runs on
// vendored files. Fixture checkouts in a temp dir; the real repo config is asserted at the bottom.
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  scan,
  vendoredExemption,
  verifyBump,
  cmpTag,
} from '../../.github/pr-quality/slop-guard.mjs';

const DIR = 'packages/shared/src/foundation';
const PARITY = 'tests/unit/foundation-parity.test.ts';
const sha = s => createHash('sha256').update(s).digest('hex');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function checkout(
  over: { vendored?: Record<string, string>; skipParity?: boolean; ruleExemptions?: unknown } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'pq-vend-'));
  dirs.push(root);
  const files: Record<string, string> = {
    [`${DIR}/helpers.ts`]: 'export const UNUSED_VENDORED = 1;\n',
    [`${DIR}/loose.ts`]: 'export function looseAny(x: any) { return x; }\n',
    ...over.vendored,
  };
  const lockFiles: Record<string, string> = {};
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
    lockFiles[rel] = sha(text);
  }
  if (!over.skipParity) {
    mkdirSync(join(root, 'tests/unit'), { recursive: true });
    writeFileSync(join(root, PARITY), '// parity\n');
  }
  lockFiles[PARITY] = sha('// parity\n');
  writeFileSync(
    join(root, 'foundation.lock.json'),
    JSON.stringify({
      tag: 'v0.3.1',
      commit: 'a'.repeat(40),
      dir: DIR,
      parity: PARITY,
      files: lockFiles,
    })
  );
  mkdirSync(join(root, 'apps/api/src'), { recursive: true });
  writeFileSync(join(root, 'apps/api/src/own.ts'), 'export const OWN_UNUSED = 2;\n');
  const config = {
    roots: ['apps', 'packages'],
    ruleExemptions: over.ruleExemptions ?? [
      {
        rule: 'unused-export',
        path: DIR,
        reason: 'vendored foundation, byte-pinned by foundation.lock.json and the parity test',
        requires: PARITY,
      },
    ],
  };
  return { root, config };
}
const ids = (m: Map<string, string>) => [...m.keys()];
// the offline stand-in for the foundation repo: these tests must never touch the network
const offline = () => {
  throw new Error('offline');
};

describe('SLOP-VENDORED-1', () => {
  it('waives unused-export for the vendored folder, but not for our own code', () => {
    const { root, config } = checkout();
    const found = ids(scan({ root, config }));
    expect(found.some(i => i.startsWith(`unused-export|${DIR}/`))).toBe(false);
    expect(found.some(i => i.includes('apps/api/src/own.ts|OWN_UNUSED'))).toBe(true);
    expect(vendoredExemption(root, config).dir).toBe(DIR);
  });

  it('no other rule is waived: no-any still fires inside the vendored folder', () => {
    const { root, config } = checkout();
    expect(
      ids(scan({ root, config })).some(
        i => i.startsWith('no-any|') && i.includes(`${DIR}/loose.ts`)
      )
    ).toBe(true);
  });

  it('the exemption is OFF when the parity test is removed', () => {
    const { root, config } = checkout({ skipParity: true });
    expect(vendoredExemption(root, config)).toMatchObject({ dir: null });
    expect(ids(scan({ root, config })).some(i => i.startsWith(`unused-export|${DIR}/`))).toBe(true);
  });

  it('the exemption is OFF when the path widens beyond the vendored folder', () => {
    for (const path of ['packages', 'packages/shared', 'packages/shared/src', `${DIR}/`, '.']) {
      const { root, config } = checkout({
        ruleExemptions: [
          {
            rule: 'unused-export',
            path,
            reason: 'too wide to be a real reason here',
            requires: PARITY,
          },
        ],
      });
      expect(vendoredExemption(root, config).dir, path).toBeNull();
      expect(
        ids(scan({ root, config })).some(i => i.startsWith(`unused-export|${DIR}/`)),
        path
      ).toBe(true);
    }
  });

  it('the exemption is OFF for any other rule, a second entry, a short reason or a different parity file', () => {
    const base = { path: DIR, reason: 'a perfectly real reason for the test', requires: PARITY };
    for (const entries of [
      [{ ...base, rule: 'no-any' }],
      [
        { ...base, rule: 'unused-export' },
        { ...base, rule: 'unused-export' },
      ],
      [{ ...base, rule: 'unused-export', reason: 'short' }],
      [{ ...base, rule: 'unused-export', requires: 'tests/unit/other.test.ts' }],
    ]) {
      const { root, config } = checkout({ ruleExemptions: entries });
      expect(vendoredExemption(root, config).dir).toBeNull();
    }
  });

  it('the exemption is OFF when a vendored file no longer byte-matches the lock, or an unlocked file appears', () => {
    const a = checkout();
    writeFileSync(
      join(a.root, `${DIR}/helpers.ts`),
      'export const UNUSED_VENDORED = 1; // edited\n'
    );
    expect(vendoredExemption(a.root, a.config)).toMatchObject({ dir: null });
    expect(
      ids(scan({ root: a.root, config: a.config })).some(i => i.startsWith(`unused-export|${DIR}/`))
    ).toBe(true);
    const b = checkout();
    writeFileSync(join(b.root, `${DIR}/extra.ts`), 'export const EXTRA = 3;\n');
    expect(vendoredExemption(b.root, b.config).why).toMatch(/not in the lock/);
  });

  describe('trust boundary: the lock is PR-controlled (security review of SLOP-VENDORED-1)', () => {
    const cloneRoot = (from: string) => {
      const to = mkdtempSync(join(tmpdir(), 'pq-vend-pr-'));
      dirs.push(to);
      for (const rel of [
        `${DIR}/helpers.ts`,
        `${DIR}/loose.ts`,
        PARITY,
        'foundation.lock.json',
        'apps/api/src/own.ts',
      ]) {
        mkdirSync(dirname(join(to, rel)), { recursive: true });
        writeFileSync(join(to, rel), readFileSync(join(from, rel)));
      }
      return to;
    };
    const editLock = (root: string, fn: (l: any) => void) => {
      const f = join(root, 'foundation.lock.json');
      const l = JSON.parse(readFileSync(f, 'utf8'));
      fn(l);
      writeFileSync(f, JSON.stringify(l));
    };

    it('with --base-root, an unchanged lock keeps the exemption (and never asks the foundation repo)', () => {
      const { root: base, config } = checkout();
      const pr = cloneRoot(base);
      expect(vendoredExemption(pr, config, base, offline).dir).toBe(DIR);
    });

    it('a PR that edits the lock AND a vendored file together gets NO exemption (it cannot waive its own code)', () => {
      const { root: base, config } = checkout();
      const pr = cloneRoot(base);
      const evil = 'export const SNEAKED_IN = 1;\n';
      writeFileSync(join(pr, `${DIR}/helpers.ts`), evil);
      editLock(pr, l => {
        l.files[`${DIR}/helpers.ts`] = sha(evil); // the lock now "proves" the edited file
      });
      // read from the PR alone the edit would pass; against the base it must not
      expect(vendoredExemption(pr, config).dir).toBe(DIR);
      const r = vendoredExemption(pr, config, base, offline);
      expect(r.dir).toBeNull();
      expect(r.why).toContain('differs from the base');
      expect(
        ids(scan({ root: pr, config, baseRoot: base, upstream: offline })).some(i =>
          i.includes(`unused-export|${DIR}/helpers.ts|SNEAKED_IN`)
        )
      ).toBe(true);
    });

    it('a PR that only touches the tag or commit in the lock gets no waiver either', () => {
      const { root: base, config } = checkout();
      const pr = cloneRoot(base);
      editLock(pr, l => {
        l.tag = 'v9.9.9';
      });
      expect(vendoredExemption(pr, config, base, offline).dir).toBeNull();
    });

    it('a base without a lock has nothing to trust: no exemption', () => {
      const { root: base, config } = checkout();
      const pr = cloneRoot(base);
      rmSync(join(base, 'foundation.lock.json'));
      expect(vendoredExemption(pr, config, base, offline).dir).toBeNull();
    });
  });

  describe('path safety: lock entries are data from the PR', () => {
    const withEntry = (rel: string) => {
      const { root, config } = checkout();
      const f = join(root, 'foundation.lock.json');
      const l = JSON.parse(readFileSync(f, 'utf8'));
      l.files[rel] = 'f'.repeat(64);
      writeFileSync(f, JSON.stringify(l));
      return vendoredExemption(root, config);
    };
    it.each([
      [`${DIR}/../../../../etc/passwd`, 'dot-dot under dir'],
      ['../outside.ts', 'leading dot-dot'],
      ['/etc/passwd', 'absolute'],
      [`${DIR}/a\\..\\b.ts`, 'backslash'],
      ['', 'empty'],
    ])('rejects the lock entry %j (%s) before touching the file system', rel => {
      const r = withEntry(rel);
      expect(r.dir).toBeNull();
      expect(r.why).toMatch(/not a safe relative path|escapes/);
    });
    it('rejects a lock whose dir is absolute or climbs out of the repo', () => {
      for (const dir of ['/tmp', '../x', 'packages/../../x']) {
        const { root, config } = checkout();
        const f = join(root, 'foundation.lock.json');
        const l = JSON.parse(readFileSync(f, 'utf8'));
        l.dir = dir;
        writeFileSync(f, JSON.stringify(l));
        config.ruleExemptions[0].path = dir;
        expect(vendoredExemption(root, config).dir).toBeNull();
      }
    });
    it('a normal lock still passes', () => {
      const { root, config } = checkout();
      expect(vendoredExemption(root, config).dir).toBe(DIR);
    });
  });

  it('without a lock file there is no exemption', () => {
    const { root, config } = checkout();
    rmSync(join(root, 'foundation.lock.json'));
    expect(vendoredExemption(root, config).dir).toBeNull();
  });

  it('an old baseline entry for a waived vendored export is ignored, not reported as fixed-but-listed (no later PR has to rewrite it)', () => {
    const { root, config } = checkout();
    writeFileSync(join(root, '.pr-quality.json'), JSON.stringify(config));
    const ids = [...scan({ root, config }).keys()];
    writeFileSync(
      join(root, '.pr-quality-baseline.json'),
      JSON.stringify({ ids: [...ids, `unused-export|${DIR}/helpers.ts|UNUSED_VENDORED`] })
    );
    const guard = join(__dirname, '../../.github/pr-quality/slop-guard.mjs');
    const ok = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8' });
    expect(ok.status, ok.stderr).toBe(0);
    // with the parity test gone the waiver is off: the vendored export counts again and the listed id is honoured
    rmSync(join(root, PARITY));
    const off = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8' });
    expect(off.stderr).toMatch(/OFF/);
  });

  // Ruling SLOP-VENDORED-2: a genuine foundation bump keeps the waiver; every proof comes from a fake foundation repo (injected resolver, no network).
  describe('SLOP-VENDORED-2: a verified foundation bump', () => {
    type Up = { commit: string; onDefaultBranch: boolean; files: Map<string, Buffer> };
    const NEW_COMMIT = 'c'.repeat(40);
    const upstreamFiles = (over: Record<string, string | null> = {}) => {
      const f: Record<string, string> = {
        'packages/foundation/package.json': JSON.stringify({
          name: '@ebda/foundation',
          version: '0.4.5',
          type: 'module',
          exports: { '.': './src/index.ts', './phone': './src/phone.ts' },
        }),
        'packages/foundation/src/helpers.ts': 'export const UNUSED_VENDORED = 5;\n',
        'packages/foundation/src/loose.ts': 'export function looseAny(x: any) { return x; }\n',
        'packages/foundation/src/helpers.test.ts': 'test file, never vendored\n',
        'vectors/phone.json': '[]\n',
        'legal/clause.md': 'clause\n',
        'ops/merge-gate.sh': '#!/bin/sh\n',
        'ops/two-store.mjs': 'not in this consumer lock\n',
        'parity/foundation-parity.test.ts': '// parity v0.4.5\n',
      };
      for (const [k, v] of Object.entries(over)) v === null ? delete f[k] : (f[k] = v);
      return new Map(Object.entries(f).map(([k, v]) => [k, Buffer.from(v)]));
    };
    const fakeUp = (over: Partial<Up> = {}, files = upstreamFiles()): Up => ({
      commit: NEW_COMMIT,
      onDefaultBranch: true,
      files,
      ...over,
    });

    // writes the consumer side of a sync of `up` at `tag`, the way lib/foundation.mjs does, with the transform written out by hand
    function vendorFrom(up: Up, tag: string, commit: string) {
      const root = mkdtempSync(join(tmpdir(), 'pq-bump-'));
      dirs.push(root);
      const lockFiles: Record<string, string> = {};
      const put = (rel: string, data: Buffer | string) => {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), data);
        lockFiles[rel] = sha(data);
      };
      const pkg = JSON.parse(up.files.get('packages/foundation/package.json')!.toString());
      delete pkg.type;
      put(
        `${DIR}/package.json`,
        JSON.stringify(
          {
            ...pkg,
            foundationCommit: commit,
            exports: { '.': './index.ts', './phone': './phone.ts' },
          },
          null,
          2
        ) + '\n'
      );
      for (const [p, b] of up.files) {
        if (p.startsWith('packages/foundation/src/') && !p.endsWith('.test.ts'))
          put(`${DIR}/${p.slice(24)}`, b);
        else if (p.startsWith('vectors/') || p.startsWith('legal/')) put(`${DIR}/${p}`, b);
      }
      put('scripts/foundation/merge-gate.sh', up.files.get('ops/merge-gate.sh')!);
      put(PARITY, up.files.get('parity/foundation-parity.test.ts')!);
      writeFileSync(
        join(root, 'foundation.lock.json'),
        JSON.stringify({
          tag,
          commit,
          dir: DIR,
          parity: PARITY,
          opsDir: 'scripts/foundation',
          files: lockFiles,
          managed: [],
        })
      );
      mkdirSync(join(root, 'apps/api/src'), { recursive: true });
      writeFileSync(join(root, 'apps/api/src/own.ts'), 'export const OWN_UNUSED = 2;\n');
      return root;
    }
    const OLD = fakeUp(
      { commit: 'b'.repeat(40) },
      upstreamFiles({ 'parity/foundation-parity.test.ts': '// parity v0.4.4\n' })
    );
    const config = {
      roots: ['apps', 'packages'],
      ruleExemptions: [
        {
          rule: 'unused-export',
          path: DIR,
          reason: 'vendored foundation, byte-pinned by foundation.lock.json and the parity test',
          requires: PARITY,
        },
      ],
    };
    const resolver =
      (up: Up | Error, calls: string[] = []) =>
      (tag: string) => {
        calls.push(tag);
        if (up instanceof Error) throw up;
        return up;
      };
    const editLock = (root: string, fn: (l: any) => void) => {
      const f = join(root, 'foundation.lock.json');
      const l = JSON.parse(readFileSync(f, 'utf8'));
      fn(l);
      writeFileSync(f, JSON.stringify(l));
    };
    const bump = (up = fakeUp(), fromTag = 'v0.4.4') => ({
      base: vendorFrom(OLD, fromTag, 'b'.repeat(40)),
      pr: vendorFrom(up, 'v0.4.5', up.commit),
    });

    it('genuine bump (lock changed, every hash equals upstream at the tag): waiver ON, no unused-export finding for the vendored dir', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      const calls: string[] = [];
      const r = vendoredExemption(pr, config, base, resolver(up, calls));
      expect(r).toMatchObject({ dir: DIR, why: '' });
      expect(r.note).toContain('v0.4.4 -> v0.4.5');
      expect(calls).toEqual(['v0.4.5']);
      const found = ids(scan({ root: pr, config, baseRoot: base, upstream: resolver(up) }));
      expect(found.some(i => i.startsWith(`unused-export|${DIR}/`))).toBe(false);
    });

    it('the waiver stays narrow: our own code, and every other rule inside the vendored dir, still fail on a bump PR', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      writeFileSync(join(pr, 'apps/api/src/extra.ts'), 'export const BUMP_ALSO_EDITED_THIS = 1;\n');
      const found = ids(scan({ root: pr, config, baseRoot: base, upstream: resolver(up) }));
      expect(found.some(i => i.includes('apps/api/src/extra.ts|BUMP_ALSO_EDITED_THIS'))).toBe(true);
      expect(found.some(i => i.includes('apps/api/src/own.ts|OWN_UNUSED'))).toBe(true);
      expect(found.some(i => i.startsWith('no-any|') && i.includes(`${DIR}/loose.ts`))).toBe(true);
    });

    it('forged bump: a vendored file altered AND the lock recomputed to match it (hash differs from upstream): waiver OFF, findings count', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      const evil = 'export const SNEAKED_IN = 1;\n';
      writeFileSync(join(pr, `${DIR}/helpers.ts`), evil);
      editLock(pr, l => (l.files[`${DIR}/helpers.ts`] = sha(evil)));
      expect(vendoredExemption(pr, config).dir).toBe(DIR); // the PR's own lock alone would accept it
      const r = vendoredExemption(pr, config, base, resolver(up));
      expect(r.dir).toBeNull();
      expect(r.why).toContain(`${DIR}/helpers.ts does not match the foundation at v0.4.5`);
      expect(
        ids(scan({ root: pr, config, baseRoot: base, upstream: resolver(up) })).some(i =>
          i.includes(`unused-export|${DIR}/helpers.ts|SNEAKED_IN`)
        )
      ).toBe(true);
    });

    it('forged bump: a vendored file altered but the lock left alone: OFF (bytes on disk no longer match the lock)', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      writeFileSync(join(pr, `${DIR}/helpers.ts`), 'export const X = 1;\n');
      expect(vendoredExemption(pr, config, base, resolver(up)).why).toContain(
        'does not byte-match the lock'
      );
    });

    it('a lock naming a tag the foundation does not have: OFF', () => {
      const { base, pr } = bump();
      const gone = Object.assign(new Error("couldn't find remote ref"), { code: 'NO_TAG' });
      const r = vendoredExemption(pr, config, base, resolver(gone));
      expect(r.dir).toBeNull();
      expect(r.why).toContain('does not exist in the foundation repo');
    });

    it('foundation unreachable (network failure): OFF, fail closed, with a clear message', () => {
      const { base, pr } = bump();
      const r = vendoredExemption(
        pr,
        config,
        base,
        resolver(new Error('fatal: unable to access github.com: Could not resolve host'))
      );
      expect(r.dir).toBeNull();
      expect(r.why).toMatch(/could not be reached or read: fatal: unable to access/);
      expect(
        ids(scan({ root: pr, config, baseRoot: base, upstream: resolver(new Error('down')) })).some(
          i => i.startsWith(`unused-export|${DIR}/`)
        )
      ).toBe(true);
    });

    it('downgrade: OFF even when every hash matches that older release', () => {
      const up = fakeUp();
      const pr = vendorFrom(up, 'v0.4.5', up.commit);
      const base = vendorFrom(OLD, 'v0.4.9', 'b'.repeat(40));
      const r = vendoredExemption(pr, config, base, resolver(up));
      expect(r.dir).toBeNull();
      expect(r.why).toContain('downgrade v0.4.9 -> v0.4.5');
      expect(cmpTag('v0.4.10', 'v0.4.9')).toBe(1); // numeric, not lexical
    });

    it('an extra file the foundation does not have: OFF, whether it is in the lock or only on disk', () => {
      const up = fakeUp();
      const a = bump(up);
      writeFileSync(join(a.pr, `${DIR}/extra.ts`), 'export const E = 1;\n');
      editLock(a.pr, l => (l.files[`${DIR}/extra.ts`] = sha('export const E = 1;\n')));
      expect(vendoredExemption(a.pr, config, a.base, resolver(up)).why).toContain(
        `${DIR}/extra.ts is in the lock but not in the foundation`
      );
      const b = bump(up);
      writeFileSync(join(b.pr, `${DIR}/extra.ts`), 'export const E = 1;\n');
      expect(vendoredExemption(b.pr, config, b.base, resolver(up)).why).toContain(
        'not in the lock'
      );
      const c = bump(up);
      editLock(c.pr, l => (l.files['somewhere/else.ts'] = sha('x')));
      expect(vendoredExemption(c.pr, config, c.base, resolver(up)).dir).toBeNull();
    });

    it('a file the foundation has but the lock dropped: OFF', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      editLock(pr, l => delete l.files[`${DIR}/legal/clause.md`]);
      expect(vendoredExemption(pr, config, base, resolver(up)).why).toContain(
        'legal/clause.md is missing from the lock'
      );
    });

    it('a lock commit that is not the tag commit, or a tag not reachable from the default branch: OFF', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      expect(
        vendoredExemption(pr, config, base, resolver(fakeUp({ commit: 'd'.repeat(40) }))).why
      ).toContain('is not the foundation');
      expect(
        vendoredExemption(pr, config, base, resolver(fakeUp({ onDefaultBranch: false }))).why
      ).toContain('not reachable from the foundation main branch');
    });

    it('the PR cannot repoint dir, parity or opsDir, and a malformed lock is OFF', () => {
      const up = fakeUp();
      for (const edit of [
        (l: any) => (l.opsDir = 'scripts/other'),
        (l: any) => (l.parity = 'tests/unit/x.test.ts'),
        (l: any) => (l.tag = 'latest'),
        (l: any) => (l.files = []),
        (l: any) => (l.commit = 'zz'),
      ]) {
        const { base, pr } = bump(up);
        editLock(pr, edit);
        expect(vendoredExemption(pr, config, base, resolver(up)).dir).toBeNull();
      }
    });

    it('the PR cannot move opsDir even when the moved files are byte-identical to upstream (only the repoint rule can stop this)', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      mkdirSync(join(pr, 'scripts/other'), { recursive: true });
      writeFileSync(join(pr, 'scripts/other/merge-gate.sh'), up.files.get('ops/merge-gate.sh')!);
      rmSync(join(pr, 'scripts/foundation'), { recursive: true });
      editLock(pr, l => {
        l.files['scripts/other/merge-gate.sh'] = l.files['scripts/foundation/merge-gate.sh'];
        delete l.files['scripts/foundation/merge-gate.sh'];
        l.opsDir = 'scripts/other';
      });
      const r = vendoredExemption(pr, config, base, resolver(up));
      expect(r.dir).toBeNull();
      expect(r.why).toContain('"opsDir" changed');
    });

    it('a malformed upstream tree (no package.json) is OFF, never a throw', () => {
      const up = fakeUp({}, upstreamFiles({ 'packages/foundation/package.json': null }));
      const { base, pr } = bump(fakeUp());
      expect(vendoredExemption(pr, config, base, resolver(up)).dir).toBeNull();
    });

    // Real git, the real merge-base-tree.sh and the guard's CLI, as the "Slop baselines" job runs them. None of these cases reaches the network.
    describe('a branch cut before main bumped the foundation', () => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
      );
      const CI_DIR = join(__dirname, '../../.github/pr-quality');
      /** main: v0.4.4, then v0.4.5. The PR branches from v0.4.4 (or from v0.4.5) and applies `change`. */
      function runGuard(change: (root: string) => void, from: 'old' | 'new' = 'old') {
        const base = vendorFrom(OLD, 'v0.4.4', 'b'.repeat(40));
        const git = (...args: string[]) => {
          const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
          const r = spawnSync('git', [...id, ...args], { cwd: base, env, encoding: 'utf8' });
          expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0);
          return r.stdout.trim();
        };
        const commit = (msg: string) => {
          git('add', '-A');
          git('commit', '-qm', msg);
          return git('rev-parse', 'HEAD');
        };
        const guard = join(CI_DIR, 'slop-guard.mjs');
        const node = (...args: string[]) =>
          spawnSync(process.execPath, [guard, ...args], { env, encoding: 'utf8' });
        writeFileSync(join(base, '.pr-quality.json'), JSON.stringify(config));
        expect(node('--root', base, '--update', '--init').status).toBe(0);
        git('init', '-q', '-b', 'main');
        const old = commit('v0.4.4');
        cpSync(vendorFrom(fakeUp(), 'v0.4.5', NEW_COMMIT), base, { recursive: true });
        const bumped = commit('v0.4.5');
        git('checkout', '-q', '-b', 'pr', from === 'old' ? old : bumped);
        writeFileSync(join(base, 'README.md'), 'docs\n');
        change(base);
        git('update-ref', 'refs/pr/head', commit('pr'));
        const out = mkdtempSync(join(tmpdir(), 'pq-behind-'));
        dirs.push(out);
        git('checkout-index', '--all', `--prefix=${out}/pr/`);
        git('checkout', '-q', 'main');
        const mb = spawnSync('bash', [join(CI_DIR, 'merge-base-tree.sh'), base, `${out}/mb`], {
          env,
          encoding: 'utf8',
        });
        expect(mb.status, mb.stderr).toBe(0);
        const r = node(
          ...['--root', `${out}/pr`, '--base-root', base, '--merge-base-root', `${out}/mb`]
        );
        return { status: r.status, log: r.stdout + r.stderr };
      }

      it('passes when the PR did not touch the foundation', () => {
        const r = runGuard(() => {});
        expect(r.log).toContain('did not change foundation.lock.json');
        expect(r.status, r.log).toBe(0);
      });
      it('fails for a vendored file edited, or added, on such a branch', () => {
        const edited = runGuard(root =>
          writeFileSync(join(root, `${DIR}/helpers.ts`), 'export const SNEAKED_IN = 1;\n')
        );
        expect(edited.log).toContain('does not byte-match the lock');
        expect(edited.log).toContain('SNEAKED_IN is exported but nothing else imports it');
        expect(edited.status).toBe(1);
        const added = runGuard(root =>
          writeFileSync(join(root, `${DIR}/extra.ts`), 'export const EXTRA = 1;\n')
        );
        expect(added.log).toContain('is not in the lock');
        expect(added.status).toBe(1);
      });
      it('fails for a vendored file edited together with its lock entry', () => {
        const evil = 'export const SNEAKED_IN = 1;\n';
        const r = runGuard(root => {
          writeFileSync(join(root, `${DIR}/helpers.ts`), evil);
          editLock(root, l => (l.files[`${DIR}/helpers.ts`] = sha(evil)));
        });
        expect(r.log).toContain('downgrade v0.4.5 -> v0.4.4');
        expect(r.status).toBe(1);
      });
      it('fails for a real downgrade: the PR itself puts the older release back', () => {
        const older = vendorFrom(OLD, 'v0.4.4', 'b'.repeat(40));
        const r = runGuard(root => cpSync(older, root, { recursive: true }), 'new');
        expect(r.log).toContain('downgrade v0.4.5 -> v0.4.4');
        expect(r.status).toBe(1);
      });
      it('a verified bump still passes when the merge base is known: the lock is touched, so it is proven upstream', () => {
        const up = fakeUp();
        const { base, pr } = bump(up);
        const lock = new Set(['foundation.lock.json']);
        const calls: string[] = [];
        const mb = { dir: base, paths: lock, touched: lock };
        expect(vendoredExemption(pr, config, base, resolver(up, calls), mb).dir).toBe(DIR);
        expect(calls).toEqual(['v0.4.5']);
      });
    });

    it('verifyBump alone: same lock bytes are not its business, a missing base lock is OFF', () => {
      const up = fakeUp();
      const { base, pr } = bump(up);
      expect(
        verifyBump(
          join(base, 'foundation.lock.json'),
          join(pr, 'foundation.lock.json'),
          resolver(up)
        ).ok
      ).toBe(true);
      expect(
        verifyBump(join(base, 'nope.json'), join(pr, 'foundation.lock.json'), resolver(up)).ok
      ).toBe(false);
    });
  });

  it('the real repo: exactly one narrow entry, and the real vendored files match the lock', () => {
    const cfg = JSON.parse(readFileSync(join(__dirname, '../../.pr-quality.json'), 'utf8'));
    expect(cfg.skip).toBeUndefined(); // no whole-folder skip, ever
    expect(cfg.ruleExemptions).toHaveLength(1);
    expect(cfg.ruleExemptions[0]).toMatchObject({
      rule: 'unused-export',
      path: DIR,
      requires: PARITY,
    });
    expect(vendoredExemption(join(__dirname, '../..'), cfg)).toMatchObject({ dir: DIR });
  });
});
