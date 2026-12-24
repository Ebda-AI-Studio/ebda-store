/**
 * Fails a test during which the API Worker called a host with no stand-in (fixtures/workers-outbound.ts). One recorder serves every file
 * of a run, so in the parallel run a call may surface in a neighbour's test: the message names the method, host and path.
 */
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, expect } from 'vitest';

const BLOCKED_CALLS_URL = 'https://outbound-guard.invalid/__blocked';

async function noOutsideCall(): Promise<void> {
  const { S3_STUB } = env as unknown as { S3_STUB: { fetch(u: string): Promise<Response> } };
  const calls = await (await S3_STUB.fetch(BLOCKED_CALLS_URL)).json();
  expect(calls, 'a real outside call: add a stand-in for it in gateway-stub').toEqual([]);
}

afterEach(noOutsideCall);
afterAll(noOutsideCall);
