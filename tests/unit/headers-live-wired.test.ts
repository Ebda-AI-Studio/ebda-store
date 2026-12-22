/**
 * Register row 839: scripts/foundation/headers-live.mjs must run on a schedule against the live host classes, read-only, the probe with
 * no secret, and a red run must reach the owner. Reads the workflow from disk (tests/repo-wide-guards.txt).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const wf = readFileSync('.github/workflows/headers-live.yml', 'utf8');
const code = wf.replace(/(^|\s)#.*$/gm, '$1');
const policy = JSON.parse(readFileSync('scripts/foundation/headers-live.policy.json', 'utf8')) as {
  classes: Record<string, unknown>;
};

describe('headers-live is wired as a scheduled check', () => {
  it('runs the vendored script on a cron and on demand, never on a pull request', () => {
    expect(existsSync('scripts/foundation/headers-live.mjs')).toBe(true);
    expect(code).toMatch(/^\s{2}schedule:\s*$/m);
    expect(code).toMatch(/^\s{2}workflow_dispatch:\s*$/m);
    expect(code).not.toMatch(/pull_request|merge_group/);
    expect(code).toContain('node scripts/foundation/headers-live.mjs');
  });

  it('probes a URL for each wired host class, and every class name exists in the policy', () => {
    const urls = [...code.matchAll(/--url\s+([a-z-]+)=(https:\/\/\S+)/g)];
    expect(urls.map(m => m[1]).sort()).toEqual(['admin', 'myebda']);
    for (const m of urls) expect(Object.keys(policy.classes)).toContain(m[1]);
  });

  it('the probe uses no secret, only the notifier is handed its two, and it is read-only', () => {
    const [probe, notifier = ''] = code.split(/^ {2}notify-failure:\s*$/m);
    expect(probe).not.toContain('secrets');
    expect([...notifier.matchAll(/secrets\.(\w+)/g)].map(m => m[1])).toEqual([
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_ALERT_CHAT_ID',
    ]);
    expect(notifier).not.toContain('secrets: inherit');
    expect(code).toMatch(/permissions:\s*\n\s+contents: read\n/);
    expect(code).not.toMatch(/contents: write/);
  });

  it('a red run reaches the owner through the shared scheduled-failure notifier', () => {
    expect(code).toContain('uses: ./.github/workflows/notify-scheduled-failure.yml');
    expect(code).toContain('result: ${{ needs.probe.result }}');
  });
});
