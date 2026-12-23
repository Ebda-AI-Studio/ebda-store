import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// scripts/ci/host-lock.sh: the heavy pre-push test run is serialised host-wide on the ONE shared lock file
// (~/.claude/locks/heavy-test.lock, lockf/flock) and NEVER skipped.
const SCRIPT = join(__dirname, '../../../scripts/ci/host-lock.sh');
const env = (file: string, extra: Record<string, string> = {}) => ({
  ...process.env,
  HOST_LOCK_FILE: file,
  ...extra,
});
const fresh = () => join(mkdtempSync(join(tmpdir(), 'hl-')), 'heavy-test.lock');

describe('host-lock.sh', () => {
  it('runs the command and passes its exit code through', () => {
    const f = fresh();
    expect(spawnSync('bash', [SCRIPT, 'sh', '-c', 'exit 0'], { env: env(f) }).status).toBe(0);
    expect(spawnSync('bash', [SCRIPT, 'sh', '-c', 'exit 7'], { env: env(f) }).status).toBe(7);
  });

  it('a second run WAITS for the first (never overlaps, never skipped) and says so', async () => {
    const f = fresh();
    const log = join(f, '..', 'order.log');
    const first = spawn(
      'bash',
      [SCRIPT, 'sh', '-c', `echo first-start >> ${log}; sleep 3; echo first-end >> ${log}`],
      { env: env(f) }
    );
    await new Promise(r => setTimeout(r, 800));
    let err = '';
    const second = spawn('bash', [SCRIPT, 'sh', '-c', `echo second >> ${log}`], { env: env(f) });
    second.stderr.on('data', d => (err += d));
    const [c1, c2] = await Promise.all([
      new Promise(r => first.on('close', r)),
      new Promise(r => second.on('close', r)),
    ]);
    expect([c1, c2]).toEqual([0, 0]);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      'first-start',
      'first-end',
      'second',
    ]);
    expect(err).toContain('queues');
  }, 20000);

  it('interoperates with the manual rule: a holder taking the lock with lockf/flock directly blocks the hook', async () => {
    const f = fresh();
    const manual = process.platform === 'darwin' ? ['lockf', '-k', f] : ['flock', f];
    const holder = spawn(manual[0], [...manual.slice(1), 'sleep', '3'], { env: process.env });
    await new Promise(r => setTimeout(r, 800));
    const t0 = Date.now();
    const r = spawnSync('bash', [SCRIPT, 'echo', 'ran'], { env: env(f) });
    expect(r.status).toBe(0);
    expect(Date.now() - t0).toBeGreaterThan(1500); // it had to wait for the manual holder
    holder.kill();
  }, 20000);

  it('a killed holder frees the lock (the kernel drops it)', async () => {
    const f = fresh();
    // detached = its own process group, so killing -pid takes down bash + lockf + sleep that THIS test started and nothing else
    const holder = spawn('bash', [SCRIPT, 'sleep', '60'], { env: env(f), detached: true });
    await new Promise(r => setTimeout(r, 800));
    process.kill(-holder.pid!, 'SIGKILL');
    await new Promise(r => setTimeout(r, 500));
    const r = spawnSync('bash', [SCRIPT, 'echo', 'ran'], {
      env: env(f, { HOST_LOCK_MAX_WAIT_S: '5' }),
    });
    expect(r.status).toBe(0);
  }, 20000);

  it('on timeout it FAILS (75) and does not run the command unlocked', async () => {
    const f = fresh();
    const marker = join(f, '..', 'ran');
    const holder = spawn('bash', [SCRIPT, 'sleep', '8'], { env: env(f) });
    await new Promise(r => setTimeout(r, 800));
    const r = spawnSync('bash', [SCRIPT, 'touch', marker], {
      env: env(f, { HOST_LOCK_MAX_WAIT_S: '2' }),
    });
    expect(r.status).toBe(75);
    expect(existsSync(marker)).toBe(false);
    holder.kill();
  }, 20000);

  it('MAC-LIGHT-1 / PREPUSH-8: the gate is light and unlocked; the vitest related run is a prepush slot, never the heavy host lock', () => {
    const hook = readFileSync(join(__dirname, '../../../.husky/pre-push'), 'utf8');
    // F10: the gate is the vendored foundation script (pins, gitleaks, prettier) plus the Store's own steps (scripts/ci/pre-push-extra.sh)
    const gate =
      readFileSync(join(__dirname, '../../../scripts/foundation/pre-push-gate.sh'), 'utf8') +
      readFileSync(join(__dirname, '../../../scripts/ci/pre-push-extra.sh'), 'utf8');
    expect(hook).toContain('bash scripts/ci/pre-push-gate.sh');
    expect(hook).not.toContain('host-lock.sh bash scripts/ci/pre-push-gate.sh');
    // PREPUSH-8: the related run is capped AND runs in a prepush slot with 2 workers; self-hosted CI jobs hold the heavy lock back to
    // back, so a local push must never queue behind it (measured 2026-11-17: 30+ min waits)
    expect(gate).toMatch(/prepush-slot\.sh npx vitest related[^\n]*--maxWorkers=2/);
    expect(gate).not.toMatch(/host-lock\.sh\s+npx vitest/);
    // PREPUSH-5: scanners use the 4-slot semaphore + tree-hash cache, never the host-wide heavy lock
    expect(gate).toMatch(/prepush-slot\.sh npx vitest run/);
    expect(gate).not.toMatch(/host-lock\.sh npx vitest run/);
    expect(gate).toContain('prepush-scanner-cache.sh check');
    expect(gate).toContain('PREPUSH_RELATED_MAX');
    for (const heavy of [
      'npm run lint',
      'tsc --noEmit',
      'npm run test:unit',
      'npm run build',
      'db:generate',
    ])
      expect(hook, `${heavy} must not run in the hook`).not.toMatch(
        new RegExp(`^\\s*(npm|npx)[^#\\n]*${heavy}`, 'm')
      );
    for (const heavy of [
      'npm run lint',
      'tsc --noEmit',
      'npm run test:unit',
      'npm run build',
      'db:generate',
    ])
      expect(gate, `${heavy} belongs to CI, not the Mac`).not.toMatch(
        new RegExp(`^\\s*(npm|npx)[^#\\n]*${heavy}`, 'm')
      );
    expect(gate).toContain('check-action-pins');
    // foundation v0.4.27: the gate calls the one scan script, and the script runs gitleaks
    expect(gate).toContain('gitleaks-scan.sh" "${BASE}..HEAD"');
    expect(
      readFileSync(join(__dirname, '../../../scripts/foundation/gitleaks-scan.sh'), 'utf8')
    ).toContain('gitleaks detect --source .');
    expect(gate).toContain('vitest related');
    expect(gate).not.toContain('npm run test:unit');
    // not re-entrant: a nested lock on the same file would wait on its own parent forever, so the gate may take
    // the lock ONLY around a vitest run (the hook above no longer holds it)
    for (const m of gate.matchAll(/^\s*(?:bash\s+)?scripts\/ci\/host-lock\.sh\s+(\S+\s+\S+)/gm))
      expect(m[1]).toBe('npx vitest');
  });
});
