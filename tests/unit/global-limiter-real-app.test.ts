/**
 * End to end through the REAL app stack (`@api/app`, not a hand-built app): the (limit+1)th mutation from one IP gets the global
 * 429, and GETs are not counted. The limiter's test-env skip is read per request, so it is switched off for this file only.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const GLOBAL_MAX = 200;
let app: import('express').Express;
const saved = {
  vitest: process.env.VITEST,
  node: process.env.NODE_ENV,
  bypass: process.env.LOAD_TEST_BYPASS_TOKEN,
};

beforeAll(async () => {
  app = (await import('@api/app')).default;
  delete process.env.VITEST;
  process.env.NODE_ENV = 'development';
  delete process.env.LOAD_TEST_BYPASS_TOKEN;
});
afterAll(() => {
  if (saved.vitest !== undefined) process.env.VITEST = saved.vitest;
  process.env.NODE_ENV = saved.node;
  if (saved.bypass !== undefined) process.env.LOAD_TEST_BYPASS_TOKEN = saved.bypass;
});

describe('global limiter through the real app', () => {
  it('does not count GETs, then answers the 201st mutation from one IP with the global 429', async () => {
    const ip = '203.0.113.77';
    const send = (method: 'get' | 'post') =>
      request(app)[method]('/api/v1/__limiter_probe__').set('X-Forwarded-For', ip);
    for (let i = 0; i < GLOBAL_MAX + 5; i++) expect((await send('get')).status).not.toBe(429);
    for (let i = 0; i < GLOBAL_MAX; i++) expect((await send('post')).status).not.toBe(429);
    const over = await send('post');
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later.' },
    });
    expect(
      (await request(app).post('/api/v1/__limiter_probe__').set('X-Forwarded-For', '203.0.113.78'))
        .status
    ).not.toBe(429);
  }, 120_000);
});
