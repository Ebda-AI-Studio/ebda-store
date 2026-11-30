/**
 * exportLimiter (bulk exports, personal-data dumps, cross-store listings, document downloads) and the admin reads that now run
 * adminReadLimiter: each route has the limiter in its chain, and the limiter counts per USER and per STORE on its own bucket.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { adminReadLimiter, exportLimiter } from '@api/middleware/security';

/** uploadLimiter's number, the existing heavy-file class (security.ts). */
const EXPORT_LIMIT_PER_MINUTE = 20;
import adminRoutes from '@api/routes/admin.routes';
import authRoutes from '@api/routes/auth.routes';
import newsletterRoutes from '@api/routes/newsletter.routes';
import orderRoutes from '@api/routes/order.routes';
import platformTaxRoutes from '@api/routes/platform-tax.routes';
import taxRoutes from '@api/routes/tax.routes';
import shippingRoutes from '@api/routes/shipping.routes';
import agentCredentialRoutes from '@api/routes/agent-credential.routes';
import merchantKeyRoutes from '@api/routes/merchant-key.routes';
import merchantWebhooksRoutes from '@api/routes/merchant-webhooks.routes';

type Layer = {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
};
const chainOf = (router: unknown, path: string) =>
  (router as { stack: Layer[] }).stack
    .find(l => l.route?.path === path && l.route.methods.get)
    ?.route?.stack.map(h => h.handle) ?? [];

const EXPORTS: Array<[string, unknown, string]> = [
  ['admin export orders', adminRoutes, '/export/orders'],
  ['admin export orders xlsx', adminRoutes, '/export/orders.xlsx'],
  ['me export', authRoutes, '/me/export'],
  ['newsletter export', newsletterRoutes, '/:storeId/newsletter/subscribers/export'],
  ['newsletter export xlsx', newsletterRoutes, '/:storeId/newsletter/subscribers/export.xlsx'],
  ['orders export xlsx', orderRoutes, '/export.xlsx'],
  [
    'platform tax document',
    platformTaxRoutes,
    '/tax-verification/:storeId/documents/:documentId/file',
  ],
  ['store tax document', taxRoutes, '/:storeId/tax/profile/documents/:documentId/file'],
  ['area rates export', shippingRoutes, '/:storeId/shipping/area-rates/export.xlsx'],
];
const READS: Array<[string, unknown, string]> = [
  ['admin users list', adminRoutes, '/users'],
  ['admin customers list', adminRoutes, '/customers'],
  ['admin audit logs list', adminRoutes, '/audit-logs'],
  ['agent key', agentCredentialRoutes, '/:id/integrations/agent-key'],
  ['merchant keys', merchantKeyRoutes, '/:id/integrations/merchant-keys'],
  ['webhooks list', merchantWebhooksRoutes, '/'],
  ['webhook deliveries', merchantWebhooksRoutes, '/:id/deliveries'],
  ['webhook delivery', merchantWebhooksRoutes, '/:id/deliveries/:deliveryId'],
];

describe('limiters in the chain, right before the handler (after the auth guards)', () => {
  for (const [name, router, path] of EXPORTS)
    it(`export: ${name}`, () => {
      const chain = chainOf(router, path);
      expect(chain.length, 'route not found').toBeGreaterThan(0);
      expect(chain.at(-2)).toBe(exportLimiter);
      expect(chain.includes(adminReadLimiter)).toBe(false); // its own bucket, not the page-load one
    });
  for (const [name, router, path] of READS)
    it(`read: ${name}`, () => {
      const chain = chainOf(router, path);
      expect(chain.length, 'route not found').toBeGreaterThan(0);
      expect(chain.at(-2)).toBe(adminReadLimiter);
    });
});

describe('exportLimiter counts per user and per store, with the existing 429 body', () => {
  const app = express();
  app.get(
    '/stores/:storeId/export',
    (req, _res, next) => {
      req.user = { userId: String(req.header('x-user')) } as never;
      next();
    },
    exportLimiter,
    (_req, res) => void res.json({ ok: true })
  );
  const hit = (user: string, store: string) =>
    request(app).get(`/stores/${store}/export`).set('x-user', user);

  it('the (limit+1)th request of one user on one store is 429; another user and another store are unaffected', async () => {
    const u = `u-${Date.now()}`;
    for (let i = 0; i < EXPORT_LIMIT_PER_MINUTE; i++) expect((await hit(u, 's1')).status).toBe(200);
    const over = await hit(u, 's1');
    expect(over.status).toBe(429);
    expect(over.body).toEqual({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many export requests, please slow down.' },
    });
    expect((await hit(`other-${u}`, 's1')).status).toBe(200);
    expect((await hit(u, 's2')).status).toBe(200);
  }, 30_000);

  it('does not share the adminReadLimiter counter', async () => {
    const a = express();
    a.get(
      '/r',
      (req, _res, next) => {
        req.user = { userId: 'shared-bucket-user' } as never;
        next();
      },
      adminReadLimiter,
      (_req, res) => void res.json({ ok: true })
    );
    for (let i = 0; i < 5; i++) await request(a).get('/r');
    const u = `fresh-${Date.now()}`;
    for (let i = 0; i < EXPORT_LIMIT_PER_MINUTE; i++) expect((await hit(u, 's9')).status).toBe(200);
  });
});
