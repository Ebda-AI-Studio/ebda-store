import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BLOCKED_CALLS_URL,
  outboundGuard,
  PROBE_URL,
} from '../../apps/api/workers-test/fixtures/workers-outbound';

// Register row 3508: the built-Worker tests called real outside services. Nothing in that lane may reach the internet.
const read = (f: string) => readFileSync(`apps/api/${f}`, 'utf8');

describe('workerd tests: no outside call', () => {
  it('records every call it is asked to make, refuses it, and hands the list over once', async () => {
    const refused = outboundGuard({ method: 'POST', url: 'https://api.example.com/v1/push?k=1' });
    expect(refused.status).toBe(503);
    const ask = () => outboundGuard({ method: 'GET', url: BLOCKED_CALLS_URL }).json();
    expect(await ask()).toEqual(['POST https://api.example.com/v1/push']);
    expect(await ask()).toEqual([]);
  });

  it('answers the probe without recording it', async () => {
    expect(await outboundGuard({ method: 'GET', url: PROBE_URL }).json()).toEqual({ guard: true });
    expect(await outboundGuard({ method: 'GET', url: BLOCKED_CALLS_URL }).json()).toEqual([]);
  });

  it('every Worker of the lane names its way out, the test runner included', () => {
    const config = read('vitest.workers.config.mts');
    // a Worker definition is what carries a compatibility date: one added without `outboundService` reaches the internet
    const workers = config.match(/\bcompatibilityDate: /g) ?? [];
    expect(workers.length).toBeGreaterThan(0);
    expect(config.match(/\boutboundService: /g)).toHaveLength(workers.length);
    expect(config.match(/\boutboundService: 'gateway-stub',/g)).toHaveLength(workers.length - 1);
  });

  it('is the only way out of the gateway stand-in, which every bundle Worker goes through', () => {
    const config = read('vitest.workers.config.mts');
    expect(config).toMatch(/name: 'gateway-stub',[^`]*?outboundService: outboundGuard,/);
    expect(config).toMatch(/\['api', 'api-zone'\][^`]*?outboundService: 'gateway-stub'/);
    expect(config).toContain("setupFiles: ['./workers-test/outbound-setup.ts']");
  });

  it('the setup file asks the same address and fails the test on any recorded call', () => {
    const setup = read('workers-test/outbound-setup.ts');
    expect(setup).toContain(BLOCKED_CALLS_URL);
    expect(setup).toContain('afterEach(noOutsideCall)');
    expect(setup).toContain('afterAll(noOutsideCall)');
  });
});
