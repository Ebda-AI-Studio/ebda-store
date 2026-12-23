/**
 * Fails a test during which this lane made a call that nothing stubbed (workers-test/fixtures/do-outbound.ts). One recorder
 * serves every file of the run, so a call may surface in a neighbour's test: the message names the method, host and path.
 * The list is asked through a binding, so a test's own `fetch` stub does not answer for it.
 */
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, expect } from 'vitest';

const BLOCKED_CALLS_URL = 'https://outbound-guard.invalid/__blocked';

async function noOutsideCall(): Promise<void> {
  const { OUTBOUND_GUARD } = env as unknown as {
    OUTBOUND_GUARD: { fetch(u: string): Promise<Response> };
  };
  const calls = await (await OUTBOUND_GUARD.fetch(BLOCKED_CALLS_URL)).json();
  expect(calls, 'a real outside call: stub it in the test that makes it').toEqual([]);
}

afterEach(noOutsideCall);
afterAll(noOutsideCall);
