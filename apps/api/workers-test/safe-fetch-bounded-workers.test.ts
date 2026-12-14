import { afterEach, describe, expect, it } from 'vitest';
import { safeFetchBounded, setHostResolver } from '../src/lib/safe-fetch';

// On real workerd: the streaming byte cap must cancel the body (a Content-Length header is never trusted) and https-only must
// hold on the Workers runtime too. fetch is replaced by a stub, so no network is used.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('safeFetchBounded on workerd', () => {
  it('cancels an oversized stream and enforces https', async () => {
    setHostResolver(async () => [{ address: '93.184.216.34' }]);
    let pulled = 0;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            pulled++;
            c.enqueue(new Uint8Array(1024));
            if (pulled > 1000) c.close();
          },
        }),
        { headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;
    await expect(
      safeFetchBounded('https://shop.example/p.json', { maxBytes: 4096 })
    ).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
    expect(pulled).toBeLessThan(20);
    await expect(
      safeFetchBounded('http://shop.example/p.json', { maxBytes: 4096 })
    ).rejects.toThrow(/disallowed protocol/);
  });
});
