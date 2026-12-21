/**
 * `redis.incrementFixedWindow`: the counter behind the per-store contact cap (FU46-1b, 20 messages per window) and the
 * agent-checkout link cap. Ported from the Postgres integration file tests/integration/storefront-contact-routing.test.ts
 * (M11, register row 1083), where the two cap cases ran against a real Redis: the 21st hit counts past the cap, another key is
 * unaffected, the window is FIXED (dropped hits never extend the TTL), a key found without a TTL is repaired, and an unavailable
 * Redis answers 0 (fail-open).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redis } from '@api/services/redis.service';

class FakeClient {
  readonly values = new Map<string, number>();
  readonly expiresAt = new Map<string, number>();
  now = 0;
  private live(k: string) {
    const at = this.expiresAt.get(k);
    if (at !== undefined && at <= this.now) {
      this.values.delete(k);
      this.expiresAt.delete(k);
    }
  }
  async incr(k: string) {
    this.live(k);
    this.values.set(k, (this.values.get(k) ?? 0) + 1);
    return this.values.get(k)!;
  }
  async ttl(k: string) {
    this.live(k);
    if (!this.values.has(k)) return -2;
    const at = this.expiresAt.get(k);
    return at === undefined ? -1 : Math.ceil(at - this.now);
  }
  async expire(k: string, s: number) {
    this.expiresAt.set(k, this.now + s);
    return 1;
  }
}

const WINDOW = 3600;
const setup = (available = true) => {
  const client = new FakeClient();
  vi.spyOn(redis, 'isAvailable').mockReturnValue(available);
  vi.spyOn(
    redis as unknown as { getConnectedClient: () => unknown },
    'getConnectedClient'
  ).mockReturnValue(client);
  return client;
};

afterEach(() => vi.restoreAllMocks());

describe('redis.incrementFixedWindow (per-store contact cap)', () => {
  it('counts every hit, so the 21st is past a cap of 20, and another store is unaffected', async () => {
    setup();
    const counts: number[] = [];
    for (let i = 0; i < 21; i++)
      counts.push(await redis.incrementFixedWindow('contact:store-a', WINDOW));
    expect(counts[19]).toBe(20);
    expect(counts[20]).toBe(21);
    expect(await redis.incrementFixedWindow('contact:store-b', WINDOW)).toBe(1);
  });

  it('the window is FIXED: over-cap hits never extend the TTL, and the count resets after it', async () => {
    const client = setup();
    for (let i = 0; i < 20; i++) await redis.incrementFixedWindow('contact:store-a', WINDOW);
    client.now = WINDOW - 100; // 100 s left of the window
    for (let i = 0; i < 3; i++) await redis.incrementFixedWindow('contact:store-a', WINDOW);
    expect(await client.ttl('ratelimit:contact:store-a')).toBe(100); // not re-armed to the full window
    client.now = WINDOW; // the window elapsed
    expect(await redis.incrementFixedWindow('contact:store-a', WINDOW)).toBe(1);
    expect(await client.ttl('ratelimit:contact:store-a')).toBe(WINDOW);
  });

  it('a key found without a TTL (a crash between INCR and EXPIRE) is repaired', async () => {
    const client = setup();
    client.values.set('ratelimit:contact:store-a', 5);
    expect(await redis.incrementFixedWindow('contact:store-a', WINDOW)).toBe(6);
    expect(await client.ttl('ratelimit:contact:store-a')).toBe(WINDOW);
  });

  it('answers 0 when Redis is unavailable (fail-open)', async () => {
    setup(false);
    expect(await redis.incrementFixedWindow('contact:store-a', WINDOW)).toBe(0);
  });
});
