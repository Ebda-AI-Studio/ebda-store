/**
 * Ruling BACKUP-WATCH-1: without its two Telegram secrets the status Worker runs but every alarm is silent. The deploy therefore
 * stops when a name is missing on the Worker (names only, `wrangler secret list` never returns values), like ebda-api and ebda-web.
 * The check is run here as the workflow has it, with a stand-in for the name list.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = path.resolve(__dirname, '../..');
const NAMES = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_ALERT_CHAT_ID'];
const wf = parse(
  readFileSync(path.join(ROOT, '.github/workflows/cf-status-deploy.yml'), 'utf8')
) as {
  jobs: { deploy: { steps: { name?: string; run?: string; if?: string }[] } };
};
const steps = wf.jobs.deploy.steps;
const at = steps.findIndex(s => s.name === 'Require configured runtime secrets');

/** Runs the step with `npx` replaced by a function that prints the given names the way wrangler does. */
function runStep(present: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'status-secrets-'));
  try {
    const list = path.join(dir, 'list.json');
    writeFileSync(list, JSON.stringify(present.map(name => ({ name, type: 'secret_text' }))));
    return spawnSync('bash', ['-e', '-c', `npx() { cat "$LIST"; }\n${steps[at]?.run ?? ''}`], {
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: dir, LIST: list },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('cf-status-deploy.yml: the alarm cannot be deployed mute', () => {
  it('the check runs before the deploy and is never skipped', () => {
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(steps.findIndex(s => s.run?.includes('wrangler deploy')));
    expect(steps[at].if).toBeUndefined();
    expect(steps[at].run).toContain('wrangler secret list --name ebda-status');
  });
  it('both names present passes; each missing name fails and is named', () => {
    expect(runStep([...NAMES, 'STATUS_SECRET']).status).toBe(0);
    for (const gone of NAMES) {
      const r = runStep(NAMES.filter(n => n !== gone));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(`Missing Worker secret on ebda-status: ${gone}`);
    }
  });
  it('the names are the ones the Worker sends with', () => {
    const src = readFileSync(path.join(ROOT, 'apps/status/src/alert.ts'), 'utf8');
    for (const n of NAMES) expect(src).toContain(`!env.${n}`);
  });
});
