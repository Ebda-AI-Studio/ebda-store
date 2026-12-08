/**
 * "Scan now": a scan that could not be started gives the owner's hour back; a started one keeps it, and a super admin's failed
 * start never clears the hour the owner used. The real limiter runs (it is skipped under vitest by default, hence the wrapper).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Express, type Request } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({ send: vi.fn(), role: 'store_admin' }));

vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: h.send } }));
vi.mock('@api/services/inventory/stock-scan-gate', () => ({
  stockScanGate: async () => ({ allowed: true }),
}));
vi.mock('@api/middleware/scan-now-limiter', async importOriginal => {
  const real = await importOriginal<typeof import('@api/middleware/scan-now-limiter')>();
  return {
    createScanNowLimiter: (kind: 'reorder' | 'low-stock' | 'deadstock') =>
      real.createScanNowLimiter(kind, { skip: (req: Request) => req.user?.role === 'super_admin' }),
  };
});

import { stockScanNow } from '@api/middleware/stock-scan-now';

const KINDS = ['reorder', 'low-stock', 'deadstock'] as const;

function appFor(kind: (typeof KINDS)[number]): Express {
  const scan = stockScanNow(kind);
  const app = express();
  app.use((req, _res, next) => {
    req.user = { userId: 'u1', role: h.role } as never;
    next();
  });
  app.post('/:storeId', scan.allowed, scan.limiter, scan.start);
  app.use(((_err, _req, res, _next) => res.status(500).end()) as express.ErrorRequestHandler);
  return app;
}

describe.each(KINDS)('%s: the hour of a scan', kind => {
  let press: (role?: string) => Promise<number>;
  beforeEach(() => {
    h.send.mockReset().mockResolvedValue({ ids: ['e1'] });
    const app = appFor(kind);
    const store = `/${crypto.randomUUID()}`;
    press = async (role = 'store_admin') => {
      h.role = role;
      return (await request(app).post(store)).status;
    };
  });

  it('a scan that could not start gives it back, a started one does not', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await press()).toBe(500);
    expect(await press()).toBe(202);
    expect(await press()).toBe(429);
  });

  it("a super admin's failed start does not clear the hour the owner used", async () => {
    expect(await press()).toBe(202);
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await press('super_admin')).toBe(500);
    expect(await press()).toBe(429);
  });
});
