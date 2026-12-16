/**
 * Every workflow with a `schedule:` trigger must tell the owner when it goes red.
 *
 * Why: scheduled runs do not show on a PR or on main's checks. Semgrep failed four Sundays running and prod-smoke-journey ~20 runs
 * (2026-11) while main CI was green, and nobody was told. The fix is ONE mechanism, .github/workflows/notify-scheduled-failure.yml
 * (deduped: one issue per workflow, one page a day), called by a final job in each scheduled workflow. Workflows are DISCOVERED by
 * glob, so a new scheduled workflow without the job fails here instead of going silent.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const WF_DIR = join(__dirname, '../../.github/workflows');
const REUSABLE = 'notify-scheduled-failure.yml';
const stripComments = (s: string) => s.replace(/(^|\s)#.*$/gm, '$1');
const read = (f: string) => stripComments(readFileSync(join(WF_DIR, f), 'utf8'));
const all = readdirSync(WF_DIR).filter(f => /\.ya?ml$/.test(f));
// `schedule:` as a key under `on:` (not prose, comments are stripped).
const scheduled = all.filter(f => /^\s{2}schedule:\s*$/m.test(read(f)));

/** These carry their own notifier (a job that messages Telegram on a scheduled failure, not only on push). */
const OWN_NOTIFIER = ['ci.yml', 'cf-backup.yml', 'cf-backup-drill.yml'];

/** The text of one top-level job (from `  <id>:` to the next `  <id>:` or EOF). */
function jobs(src: string): Record<string, string> {
  const body = src.split(/^jobs:\s*$/m)[1] ?? '';
  const out: Record<string, string> = {};
  const parts = body.split(/^  ([A-Za-z0-9_-]+):\s*$/m);
  for (let i = 1; i < parts.length; i += 2) out[parts[i]] = parts[i + 1];
  return out;
}

describe('scheduled workflows alert on failure', () => {
  it('discovers the scheduled workflows (guards against an empty-set pass)', () => {
    expect(scheduled.length).toBeGreaterThanOrEqual(7);
    expect(scheduled).toContain('semgrep.yml');
    expect(scheduled).toContain('prod-smoke-journey.yml');
    expect(all).toContain(REUSABLE);
  });

  it('the exemption list only names workflows that really have their own scheduled-failure notifier', () => {
    for (const f of OWN_NOTIFIER) {
      expect(scheduled, `${f} is no longer scheduled: drop it from OWN_NOTIFIER`).toContain(f);
      const js = jobs(read(f));
      const n = Object.entries(js).find(([id]) => /notify/.test(id));
      expect(n, `${f} has no notify job`).toBeTruthy();
      expect(n![1], `${f} notifier must page Telegram`).toMatch(/api\.telegram\.org/);
      const cond = (n![1].match(/^\s{4}if:\s*(.+)$/m) ?? [])[1] ?? '';
      expect(cond, `${f} notifier must not be limited to push`).not.toMatch(
        /event_name\s*==\s*'push'/
      );
    }
  });

  it('the backup notifiers also page on a job that was cancelled (a job-level timeout reports cancelled, not failure)', () => {
    for (const f of ['cf-backup.yml', 'cf-backup-drill.yml']) {
      const n = Object.entries(jobs(read(f))).find(([id]) => /notify/.test(id))!;
      const cond = (n[1].match(/^\s{4}if:\s*(.+)$/m) ?? [])[1] ?? '';
      expect(cond, `${f} notifier must page on 'failure'`).toMatch(/result\s*==\s*'failure'/);
      expect(cond, `${f} notifier must page on 'cancelled'`).toMatch(/result\s*==\s*'cancelled'/);
    }
  });

  for (const f of scheduled.filter(x => !OWN_NOTIFIER.includes(x))) {
    it(`${f} calls ${REUSABLE} from a final always() job`, () => {
      const js = jobs(read(f));
      const caller = Object.entries(js).filter(([, t]) =>
        t.includes(`uses: ./.github/workflows/${REUSABLE}`)
      );
      expect(caller.length, `${f}: no job calls the failure notifier`).toBe(1);
      const [id, text] = caller[0];
      expect(text).toMatch(/^\s{4}if:.*always\(\)/m);
      expect(text, 'must run for scheduled runs').toMatch(/^\s{4}if:.*'schedule'/m);
      expect(text, 'result must come from the watched jobs').toMatch(
        /result:\s*\$\{\{\s*needs\.[\w-]+\.result/
      );
      // It must watch every other job in the file, or a red job it does not wait for is invisible.
      const others = Object.keys(js).filter(j => j !== id && !/^notify/.test(j));
      const needs = (text.match(/needs:\s*\[([^\]]*)\]/) ?? [])[1] ?? '';
      for (const o of others) expect(needs, `${f}: notifier does not need ${o}`).toContain(o);
      expect(text, 'least privilege').toMatch(/issues:\s*write/);
    });
  }

  it('row 722: one alert at a time per watched workflow, and the page goes out BEFORE the issue is touched', () => {
    const raw = readFileSync(join(WF_DIR, REUSABLE), 'utf8');
    const src = stripComments(raw);
    // a concurrency group named after the watched workflow, queued (never cancelled: a page must not be dropped)
    expect(src).toMatch(
      /concurrency:\s*\n\s+group: notify-scheduled-failure-\$\{\{ inputs\.workflow-name \}\}\s*\n\s+cancel-in-progress: false/
    );
    // the Telegram call comes before `gh issue comment` / `gh issue create`
    const page = src.indexOf('api.telegram.org');
    expect(page).toBeGreaterThan(-1);
    expect(src.indexOf('gh issue comment "$n"')).toBeGreaterThan(page);
    expect(src.indexOf('gh issue create --label scheduled-red')).toBeGreaterThan(page);
  });

  it('the notifier is safe: no pull_request_target, owner-guarded, never echoes a secret', () => {
    const src = read(REUSABLE);
    expect(src).not.toMatch(/pull_request_target/);
    expect(src).toMatch(/github\.repository_owner == 'Ebda-AI-Studio'/);
    expect(src).toMatch(/dry-run/);
    expect(scheduled.map(f => read(f)).join('\n')).not.toMatch(/secrets:\s*inherit/);
    expect(src).not.toMatch(/echo[^\n]*TELEGRAM_BOT_TOKEN/);
    expect(src).toMatch(/^permissions:\s*\n\s+contents: read/m);
  });
});
