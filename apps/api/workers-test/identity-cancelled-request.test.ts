/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A cancelled request no longer blocks the next one: `POST /auth/session` on the BUILT Worker. The first request of an account
 * is cancelled while the identity service is answering; the same account, and another one, must then be answered in normal time.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const ANSWER_MS = 2_500; // the stub holds the first read for 1.5 s
let ip = 1;

async function openSession(sub: string, cancelAfterMs?: number) {
  const token = await identityAccessToken({ sub, stores: [] });
  const ctl = new AbortController();
  const start = Date.now();
  if (cancelAfterMs) setTimeout(() => ctl.abort(), cancelAfterMs);
  const run = e.API.fetch('https://api.ebda.app/api/v1/auth/session', {
    method: 'POST',
    signal: ctl.signal,
    headers: { 'cf-connecting-ip': `10.9.6.${ip++}`, authorization: `Bearer ${token}` },
  }).then(
    async r => {
      const body = (await r.json()) as { data?: { user?: { id?: string } } };
      return `${r.status} ${body.data?.user?.id}`;
    },
    (x: Error) => x.name
  );
  const outcome = await Promise.race([
    run,
    new Promise<string>(r => setTimeout(() => r('no answer'), 8_000)),
  ]);
  return { outcome, ms: Date.now() - start };
}

describe.skipIf(e.E2E_DB === '1')('a cancelled request no longer blocks the next one', () => {
  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    expect((await openSession('warm-up')).outcome).toBe('200 warm-up');
  }, 60_000);

  it('the same account is answered after its first request was cancelled, and so is another one', async () => {
    expect((await openSession('heldstate-a', 600)).outcome).toBe('AbortError');
    const other = await openSession('other-a');
    const again = await openSession('heldstate-a');
    const third = await openSession('heldstate-a');
    expect(other.outcome).toBe('200 other-a');
    expect(again.outcome).toBe('200 heldstate-a');
    expect(third.outcome).toBe('200 heldstate-a');
    expect(Math.max(other.ms, again.ms, third.ms)).toBeLessThan(ANSWER_MS);
  }, 60_000);

  it('two requests at once, the first cancelled: the second and another account are answered', async () => {
    const first = openSession('heldstate-b', 600);
    await new Promise(r => setTimeout(r, 200));
    const [second, other] = await Promise.all([openSession('heldstate-b'), openSession('other-b')]);
    expect((await first).outcome).toBe('AbortError');
    expect(second.outcome).toBe('200 heldstate-b');
    expect(other.outcome).toBe('200 other-b');
    expect(Math.max(second.ms, other.ms)).toBeLessThan(ANSWER_MS);
  }, 60_000);
});
