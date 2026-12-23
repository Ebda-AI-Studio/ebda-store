/**
 * Row 3508: this lane has no way out to the internet. Without `outboundService` the probe's reserved name does not resolve and the
 * first case fails; nothing outside is called either way.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const PROBE_URL = 'https://outbound-guard.invalid/__probe';

describe('workers-do: no outside call', () => {
  it('a call nothing stubbed ends at the guard', async () => {
    const res = await fetch(PROBE_URL);
    expect(await res.json()).toEqual({ guard: true });
  });

  it('a reserved name is a dead host, as before', async () => {
    await expect(fetch('https://dead.example.test/')).rejects.toThrow();
  });

  it('the setup file has its binding to ask for the recorded calls', async () => {
    const { OUTBOUND_GUARD } = env as unknown as {
      OUTBOUND_GUARD: { fetch(u: string): Promise<Response> };
    };
    const res = await OUTBOUND_GUARD.fetch(PROBE_URL);
    expect(await res.json()).toEqual({ guard: true });
  });
});
