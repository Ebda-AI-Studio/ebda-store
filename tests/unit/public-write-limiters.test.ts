/** Every public storefront write carries a limiter of its own, on the route, besides the app and router ones. */
import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createPublicFormLimiter } from '@api/middleware/public-form-limiter';
import { isLimiter, mountPrefix, type Layer } from '../helpers/rate-limit-walk';

/** Limited inside a wrapper the walk cannot see into. */
const OWN_LIMITERS_WRAPPED = [
  'POST /public/cart/whatsapp-optin', // per-user and per-store limiters (createWhatsAppOptInHandlers)
];

function unlimitedPublicWrites(stack: Layer[], prefix = ''): string[] {
  return stack.flatMap(l => {
    if (l.route) {
      const full = `${prefix}${l.route.path}`;
      if (!/\/public\//.test(full) || l.route.stack.some(h => isLimiter(h.handle))) return [];
      return Object.keys(l.route.methods)
        .filter(m => m !== 'get')
        .map(m => `${m.toUpperCase()} ${full}`);
    }
    return Array.isArray(l.handle?.stack)
      ? unlimitedPublicWrites(l.handle.stack, prefix + mountPrefix(l))
      : [];
  });
}

describe('public write routes', () => {
  it('each has a limiter on the route', async () => {
    const { default: api } = await import('@api/routes');
    const found = unlimitedPublicWrites((api as unknown as { stack: Layer[] }).stack);
    expect(found.sort()).toEqual(OWN_LIMITERS_WRAPPED);
  }, 60_000);

  it('a form limiter stops the 61st in a minute, for that store, address and form only', async () => {
    const app = express();
    app.set('trust proxy', true);
    for (const form of ['x', 'y'])
      app.post(
        `/public/:storeId/${form}`,
        createPublicFormLimiter(`test-${form}`, () => false),
        (_req, res) => {
          res.sendStatus(201);
        }
      );
    const post = async (path: string, ip = '203.0.113.1') =>
      (await request(app).post(path).set('X-Forwarded-For', ip)).status;
    for (let i = 0; i < 60; i++) expect(await post('/public/a/x')).toBe(201);
    expect(await post('/public/a/x')).toBe(429);
    expect(await post('/public/a/x', '203.0.113.2')).toBe(201);
    expect(await post('/public/b/x')).toBe(201);
    expect(await post('/public/a/y')).toBe(201);
  });
});
