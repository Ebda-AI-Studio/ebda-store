/**
 * Row 3508: this lane has no way out to the internet, proven inside it. Without `outboundService` on the test runner or on
 * `gateway-stub` the probe's reserved name does not resolve and the first cases fail; nothing outside is called either way.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const PROBE_URL = 'https://outbound-guard.invalid/__probe';

const { S3_STUB } = env as unknown as { S3_STUB: { fetch(u: string): Promise<Response> } };

describe('built-Worker lane: no outside call', () => {
  it('a call nothing in the gateway stand-in answers ends at the guard', async () => {
    const res = await S3_STUB.fetch(PROBE_URL);
    expect(await res.json()).toEqual({ guard: true });
  });

  it('a call a test makes itself ends there too', async () => {
    const res = await fetch(PROBE_URL);
    expect(await res.json()).toEqual({ guard: true });
  });

  it('a reserved name is a dead host, as before', async () => {
    await expect(fetch('https://dead.example.test/')).rejects.toThrow();
  });
});
