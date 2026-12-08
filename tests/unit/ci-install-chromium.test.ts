/**
 * scripts/ci/install-chromium.sh, run for real with stand-in commands on PATH: which commands it calls, in which order, and its exit code.
 * Three merge queue runs on 2026-12-08 were red because the step waited for an Ubuntu mirror it did not need.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/ci/install-chromium.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** `starts`: does the browser start before apt / after apt. */
function run(o: {
  os?: string;
  download?: boolean;
  starts: [boolean, boolean];
  arabicFont?: boolean;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'install-chromium-'));
  dirs.push(dir);
  const log = path.join(dir, 'calls.log');
  const aptDone = path.join(dir, 'apt-done');
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(path.join(dir, name), 0o755);
  };
  stub('uname', `echo ${o.os ?? 'Linux'}`);
  stub('timeout', `while [[ "$1" == -* ]]; do shift 2; done; shift; exec "$@"`);
  stub(
    'sudo',
    `echo "sudo $(echo "$*" | sed 's/PATH=[^ ]*/PATH/')" >> "${log}"; [ "$1" = env ] && exec "$@"; exit 0`
  );
  stub(
    'npx',
    `echo "npx $*" >> "${log}"; case "$*" in *install-deps*) touch "${aptDone}";; *) exit ${o.download === false ? 1 : 0};; esac`
  );
  stub(
    'node',
    `echo launch >> "${log}"; if [ -e "${aptDone}" ]; then exit ${o.starts[1] ? 0 : 1}; else exit ${o.starts[0] ? 0 : 1}; fi`
  );
  stub('fc-list', `if [ -e "${aptDone}" ] || ${o.arabicFont !== false}; then echo FreeSerif; fi`);
  const r = spawnSync('/bin/bash', [SCRIPT], {
    env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { code: r.status, calls, out: r.stdout + r.stderr };
}
const usesApt = (calls: string[]) => calls.some(c => /install-deps|--with-deps/.test(c));

describe('install-chromium.sh', () => {
  it('a browser that starts needs no apt at all', () => {
    const r = run({ starts: [true, true] });
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['npx playwright install chromium', 'launch']);
  });

  it('a browser that does not start gets the system packages, then has to start', () => {
    const r = run({ starts: [false, true] });
    expect(r.code, r.out).toBe(0);
    expect(usesApt(r.calls)).toBe(true);
    expect(r.calls.at(-1)).toBe('launch');
  });

  it('no Arabic font on the machine also asks for the packages', () => {
    const r = run({ starts: [true, true], arabicFont: false });
    expect(r.code, r.out).toBe(0);
    expect(usesApt(r.calls)).toBe(true);
  });

  it('is red when the browser still does not start, and when it cannot be downloaded', () => {
    const broken = run({ starts: [false, false] });
    expect(broken.code).toBe(1);
    expect(broken.out).toContain('::error::');
    const missing = run({ download: false, starts: [true, true] });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain('::error::');
  });

  it('the time limit on apt runs as root, so it can end apt-get (no orphan that holds the lock)', () => {
    const apt = run({ starts: [false, true] }).calls.find(c => /install-deps/.test(c));
    expect(apt).toMatch(/^sudo env PATH timeout -k \d+ \d+ npx playwright install-deps chromium$/);
  });

  it('macOS: the browser only, no apt and no launch check', () => {
    const r = run({ os: 'Darwin', starts: [false, false] });
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['npx playwright install chromium']);
  });
});
