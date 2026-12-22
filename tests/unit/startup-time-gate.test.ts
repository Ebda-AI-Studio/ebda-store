import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FAIL_MS,
  WARN_MS,
  parseStartupMs,
  startupVerdict,
} from '../../scripts/ci/startup-time-gate.mjs';

// STARTUP-REAL-NUMBER-1221: Cloudflare's own startup number, read from `wrangler deploy` output.
const out = (ms: string) =>
  `Total Upload: 9000 KiB / gzip: 2300 KiB\nWorker Startup Time: ${ms}\nUploaded ebda-api`;

describe('startup time gate', () => {
  it('thresholds are 400 warn / 600 fail', () => {
    expect([WARN_MS, FAIL_MS]).toEqual([400, 600]);
  });
  it('parses the line (integers, decimals, last match wins)', () => {
    expect(parseStartupMs(out('87 ms'))).toBe(87);
    expect(parseStartupMs(out('412.5 ms'))).toBe(412.5);
    expect(parseStartupMs('Worker Startup Time: 10 ms\nWorker Startup Time: 20 ms')).toBe(20);
  });
  it('under 400 ms is ok', () => {
    expect(startupVerdict(out('399 ms')).level).toBe('ok');
  });
  it('400 ms and over warns, 599 still warns', () => {
    expect(startupVerdict(out('400 ms')).level).toBe('warning');
    expect(startupVerdict(out('599 ms')).level).toBe('warning');
  });
  it('600 ms and over is an error', () => {
    expect(startupVerdict(out('600 ms')).level).toBe('error');
    expect(startupVerdict(out('1200 ms')).level).toBe('error');
  });
  it('a missing line is a warning, never a silent pass', () => {
    for (const text of ['', 'Uploaded ebda-api', undefined]) {
      const v = startupVerdict(text as string);
      expect(v.level).toBe('warning');
      expect(v.ms).toBeNull();
      expect(v.message).toMatch(/NOT checked/);
    }
  });
  it('the deploy workflow keeps the deploy output and runs the gate after verify/rollback, without rolling back', () => {
    const wf = readFileSync(
      path.resolve(__dirname, '../../.github/workflows/cf-api-deploy.yml'),
      'utf8'
    );
    expect(wf).toMatch(/wrangler deploy [^\n]*\| tee "\$RUNNER_TEMP\/wrangler-deploy\.log"/);
    expect(wf.indexOf('startup-time-gate.mjs')).toBeGreaterThan(
      wf.indexOf('deploy-guard.mjs verify')
    );
    expect(wf).toMatch(/startup-time-gate\.mjs "\$RUNNER_TEMP\/wrangler-deploy\.log"/);
  });
});
