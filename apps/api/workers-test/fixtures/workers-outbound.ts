/**
 * The ONE way out of the built-Worker lane (vitest.workers.config.mts). It is the outbound service of `gateway-stub`, so every
 * call that no named stand-in there answers ends here and never reaches the internet. Each one is recorded, and
 * workers-test/outbound-setup.ts fails the test that made it. A new outside host needs a stand-in in `gateway-stub`.
 * Runs in the vitest Node process (a miniflare function service), not in workerd.
 */
import { Response } from 'miniflare';

/** Asked by the setup file: answers the recorded calls and forgets them. */
export const BLOCKED_CALLS_URL = 'https://outbound-guard.invalid/__blocked';

// Held on globalThis: the config and the end-of-run check (outbound-end-check.ts) load this file separately, in one Node process.
const held = globalThis as { __ebdaBlockedOutbound?: string[] };
const blocked = (held.__ebdaBlockedOutbound ??= []);

/** The calls not yet asked for, forgotten on the way out. */
export function takeBlocked(): string[] {
  return blocked.splice(0);
}

export function outboundGuard(request: { url: string; method: string }): Response {
  if (request.url === BLOCKED_CALLS_URL) return Response.json(blocked.splice(0));
  const { protocol, host, pathname } = new URL(request.url);
  blocked.push(`${request.method} ${protocol}//${host}${pathname}`);
  return Response.json({ message: 'blocked: no outside call from a test' }, { status: 503 });
}
