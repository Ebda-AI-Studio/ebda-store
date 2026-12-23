/**
 * Register row "authenticated GET routes have no rate limiter": `adminReadLimiter` is ONE counter per signed-in user across
 * every page-load read (600 a minute); reads a screen repeats on a timer use `adminPollLimiter`, a counter of their own, so a
 * job poll never spends the page-load budget. Both key on the user, never the address (a store's staff share one office
 * address), and can only do that when they run AFTER the auth guard.
 */
import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  adminPollLimiter,
  adminReadLimiter,
  adminSearchLimiter,
  exportLimiter,
} from '@api/middleware/security';
import { authenticate } from '@api/middleware/auth';
import { covers, isAuth, mountPrefix, type Layer } from '../helpers/rate-limit-walk';

const appFor = () => {
  const app = express();
  const signedIn: express.RequestHandler = (req, _res, next) => {
    (req as unknown as { user: { userId: string } }).user = {
      userId: String(req.header('x-test-user')),
    };
    next();
  };
  app.get('/read', signedIn, adminReadLimiter, (_req, res) => res.json({ ok: true }));
  app.get('/poll', signedIn, adminPollLimiter, (_req, res) => res.json({ ok: true }));
  return app;
};

/**
 * Every route (in mount order, each middleware only on the paths it is mounted over) where the read limiter runs before an
 * auth guard: there it would key on the address.
 */
function limiterBeforeAuth(
  stack: Layer[],
  prefix = '',
  seen: Array<{ prefix: string; handle: unknown }> = []
): string[] {
  const bad: string[] = [];
  const here = [...seen];
  for (const layer of stack) {
    if (layer.route) {
      const full = `${prefix}${layer.route.path}`;
      const chain = [
        ...here.filter(m => covers(m.prefix, full)).map(m => m.handle),
        ...layer.route.stack.map(h => h.handle),
      ];
      const limiterAt = chain.findIndex(h =>
        (
          [adminReadLimiter, adminPollLimiter, adminSearchLimiter, exportLimiter] as unknown[]
        ).includes(h)
      );
      const authAt = chain.findIndex(isAuth);
      if (limiterAt > -1 && (authAt === -1 || limiterAt < authAt)) bad.push(full);
    } else if (Array.isArray(layer.handle?.stack)) {
      bad.push(...limiterBeforeAuth(layer.handle.stack, prefix + mountPrefix(layer), here));
    } else {
      here.push({ prefix: prefix + mountPrefix(layer), handle: layer.handle });
    }
  }
  return bad;
}

describe('admin read and poll limiters', () => {
  it('polling never spends the page-load budget, and each user at one address counts apart', async () => {
    const app = appFor();
    for (let i = 0; i < 180; i++) {
      const res = await request(app).get('/poll').set('x-test-user', 'budget-user-a');
      expect(res.status).toBe(200);
    }
    const a = await request(app).get('/read').set('x-test-user', 'budget-user-a');
    expect(a.headers['ratelimit-limit']).toBe('600');
    expect(a.headers['ratelimit-remaining']).toBe('599');
    const poll = await request(app).get('/poll').set('x-test-user', 'budget-user-a');
    expect(poll.headers['ratelimit-limit']).toBe('240');
    expect(poll.headers['ratelimit-remaining']).toBe('59');
    const b = await request(app).get('/poll').set('x-test-user', 'budget-user-b');
    expect(b.headers['ratelimit-remaining']).toBe('239');
  }, 60_000);

  it('lets an owner open 60 pages in a minute and still stops a script', async () => {
    const app = appFor();
    const read = () => request(app).get('/read').set('x-test-user', 'budget-owner');
    // 60 of the heaviest pages, at about 10 counted reads each
    for (let i = 0; i < 60 * 10; i++) expect((await read()).status).toBe(200);
    const refused = await read();
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('RATE_LIMITED');
  }, 60_000);

  it('the order check reports a limiter ahead of auth, and an auth guard on another mount does not excuse it', () => {
    const root = express.Router();
    const other = express.Router();
    other.use(authenticate);
    root.use('/signed-in', other);
    root.get('/early', adminReadLimiter, authenticate);
    root.get('/none', adminReadLimiter);
    root.get('/right', authenticate, adminReadLimiter);
    expect(limiterBeforeAuth((root as unknown as { stack: Layer[] }).stack)).toEqual([
      '/early',
      '/none',
    ]);
  });

  it('never runs before the auth guard on any route', async () => {
    const { default: api } = await import('@api/routes');
    expect(limiterBeforeAuth((api as unknown as { stack: Layer[] }).stack)).toEqual([]);
  }, 60_000);
});
