/**
 * Row 3508: the outbound block of the workers-do lane, and the end-of-run check of both workerd lanes.
 * The routing itself is proven inside the lane (apps/api/workers-do/outbound-guard.test.ts).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doOutbound, PROBE_URL } from '../../apps/api/workers-test/fixtures/do-outbound';
import { checkNoCallLeft } from '../../apps/api/workers-test/fixtures/outbound-end-check';
import { takeBlocked } from '../../apps/api/workers-test/fixtures/workers-outbound';

const read = (p: string) => readFileSync(new URL(`../../apps/api/${p}`, import.meta.url), 'utf8');
const get = (url: string) => ({ url, method: 'GET' });

describe('workers-do lane: no outside call', () => {
  const before = process.exitCode;
  afterEach(() => {
    takeBlocked();
    process.exitCode = before;
    vi.restoreAllMocks();
  });

  it('records a call to a real host, and not the probe', () => {
    expect(doOutbound(get('https://api.example.com/x')).status).toBe(503);
    expect(doOutbound(get(PROBE_URL)).status).toBe(200);
    expect(takeBlocked()).toEqual(['GET https://api.example.com/x']);
  });

  it('a call still unasked when the run ends fails the run', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    checkNoCallLeft();
    expect(said).not.toHaveBeenCalled();

    doOutbound(get('https://api.example.com/late'));
    checkNoCallLeft();
    expect(process.exitCode).toBe(1);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('GET https://api.example.com/late'));
  });

  it('both lanes run the end-of-run check, and workers-do has the block and the setup file', () => {
    const doConfig = read('vitest.workers-do.config.mts');
    expect(doConfig).toContain("outboundService: 'outbound-stub'");
    expect(doConfig).toContain('workers: [doOutboundWorker]');
    expect(doConfig).toContain('serviceBindings: { OUTBOUND_GUARD: doOutbound }');
    expect(doConfig).toContain("setupFiles: ['./workers-do/outbound-setup.ts']");
    for (const cfg of [doConfig, read('vitest.workers.config.mts')]) {
      expect(cfg).toContain("'./workers-test/fixtures/outbound-end-check.ts'");
    }
  });
});
