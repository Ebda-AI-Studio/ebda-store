import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createForgotPasswordClock } from '../src/lib/min-response-time';

// Register row 765 on the production runtime (M11): the held limiter 429 is a TIMER on workerd, which schedules differently from
// node. Exactly ONE response may leave it, a response that already left wins, a closed connection is not written to, and a
// serializer that throws is logged (never an unhandled rejection).
const FLOOR_MS = 150;

function fakeRes() {
  const sent: Array<{ status: number; body: unknown; at: number }> = [];
  const res: any = {
    locals: {},
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    writableFinished: false,
    throwOnSend: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
  };
  const leave = (body: unknown) => {
    if (res.throwOnSend) throw new Error('serializer failed');
    sent.push({ status: res.statusCode, body, at: Date.now() });
    res.headersSent = res.writableEnded = true;
    return res;
  };
  // like Express: json() serialises and calls send(), so the middleware sees the re-entry
  res.send = leave;
  res.json = (body: unknown) => res.send(body);
  return { res, sent, close: () => void (res.destroyed = true) };
}

describe('forgot-password response clock on workerd', () => {
  const prev = process.env.FORGOT_PASSWORD_MIN_MS;
  const log = { warn: vi.fn(), error: vi.fn() };
  const clock = createForgotPasswordClock(log);
  beforeEach(() => {
    process.env.FORGOT_PASSWORD_MIN_MS = String(FLOOR_MS);
    log.warn.mockClear();
    log.error.mockClear();
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.FORGOT_PASSWORD_MIN_MS;
    else process.env.FORGOT_PASSWORD_MIN_MS = prev;
  });
  const arm = (r: ReturnType<typeof fakeRes>) =>
    clock.start({ path: '/forgot-password' } as any, r.res, () => {});
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  it('a limiter 429 leaves no sooner than the floor, from the stamped clock', async () => {
    const r = fakeRes();
    arm(r);
    const t0 = Date.now();
    r.res.status(429).send('Too many requests');
    expect(r.sent).toHaveLength(0);
    await wait(FLOOR_MS + 60);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.status).toBe(429);
    expect(r.sent[0]!.at - t0).toBeGreaterThanOrEqual(FLOOR_MS - 10);
  });

  it('double respond: two 429 calls send once, the second is ignored and logged', async () => {
    const r = fakeRes();
    arm(r);
    r.res.status(429).json({ a: 1 });
    r.res.status(429).json({ b: 2 });
    await wait(FLOOR_MS + 60);
    expect(r.sent.map(s => s.body)).toEqual([{ a: 1 }]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('second response')
    );
  });

  it('double respond: a response that leaves first (the error handler) wins, the held 429 is dropped', async () => {
    const r = fakeRes();
    arm(r);
    r.res.status(429).send('Too many requests'); // held
    r.res.status(500).json({ error: 'late' }); // another responder, answers at once
    await wait(FLOOR_MS + 60);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.status).toBe(500);
    expect(log.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('not sent'));
  });

  it('a serializer that throws is logged, never an unhandled rejection', async () => {
    const r = fakeRes();
    arm(r);
    r.res.throwOnSend = true;
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    r.res.status(429).json({ a: 1 });
    await wait(FLOOR_MS + 60);
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(r.sent).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('could not be sent')
    );
  });

  it('a connection that closed before the floor is not written to', async () => {
    const r = fakeRes();
    arm(r);
    r.res.status(429).send('Too many requests');
    r.close();
    await wait(FLOOR_MS + 60);
    expect(r.sent).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('not sent'));
  });

  it('a non-429 answer is untouched (passes straight through)', async () => {
    const r = fakeRes();
    arm(r);
    r.res.status(200).json({ ok: true });
    expect(r.sent).toHaveLength(1);
  });
});
