/**
 * Sign-in is public: a JSON body over the cap is refused while it is read, before it is parsed, and the token endpoint stops
 * reading past its own small cap.
 */
import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app';
import { call, testEnv } from './helpers';

// Written out here, not imported: a changed limit in the app has to fail this file.
const JSON_CAP = 64 * 1024;

/** A syntactically valid login padded to exactly `size` bytes. */
function body(size: number) {
  const base = { email: 'nobody@example.com', password: 'x', pad: '' };
  return { ...base, pad: 'x'.repeat(size - JSON.stringify(base).length) };
}
// `call` builds the body from `json` or `form` only.
const login = (json: unknown) => call('/login', { json });

describe('request body caps', () => {
  it('refuses a JSON body one byte over the cap with 413', async () => {
    const res = await login(body(JSON_CAP + 1));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE'
    );
  });

  it('reads a body of exactly the cap: the answer is about the credentials, not the size', async () => {
    const res = await login(body(JSON_CAP));
    expect(res.status).not.toBe(413);
    expect(res.status).not.toBe(500);
  });

  // The refusal alone looks the same whether the whole body was buffered first or not: count what was read.
  it('stops reading the token endpoint form at its small cap', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(1024));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled === 100) return controller.close();
          pulled += 1;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 }
    );
    const req = new Request('https://accounts.ebda.app/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '10.200.0.1',
      },
      body,
      duplex: 'half',
    } as RequestInit);
    const res = await createApp().fetch(req, testEnv(), {
      waitUntil: () => {},
      passThroughOnException() {},
    } as unknown as ExecutionContext);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_request');
    expect(pulled).toBeLessThan(10);
  });
});
