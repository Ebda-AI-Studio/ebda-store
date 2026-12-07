/**
 * Deleting a custom page: a completed delete is never answered as an error (a failing audit write is logged),
 * the storefront tag pages:<storeId> is purged, and a standard page answers 403 PAGE_PROTECTED without touching the store.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const remove = vi.fn();
const audit = vi.fn();
const purge = vi.fn();
const logError = vi.fn();
let role = 'store_admin';

vi.mock('../../middleware/auth', () => ({
  authenticate: (req: express.Request, _r: express.Response, n: express.NextFunction) => {
    (req as unknown as { user: unknown }).user = { userId: 'u1', role };
    n();
  },
  authorize: () => (_q: express.Request, _r: express.Response, n: express.NextFunction) => n(),
}));
vi.mock('../../middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: express.Request, _r: express.Response, n: express.NextFunction) => n(),
}));
vi.mock('../../middleware/store-access', () => ({
  requireStoreAccess: (_q: express.Request, _r: express.Response, n: express.NextFunction) => n(),
}));
vi.mock('../../middleware/tenant-context', () => ({
  tenantContext: (_q: express.Request, _r: express.Response, n: express.NextFunction) => n(),
}));
vi.mock('../../middleware/security', () => ({
  auditLog: (...a: unknown[]) => audit(...a),
  publicLimiter: (_q: unknown, _r: unknown, n: () => void) => n(),
}));
vi.mock('../../lib/revalidate-storefront', () => ({
  revalidateStorefront: (...a: unknown[]) => purge(...a),
}));
vi.mock('../../lib/logger', () => ({
  default: { error: (...a: unknown[]) => logError(...a), warn: () => undefined },
}));
vi.mock('../../services/pages.service', async () => {
  const shared = await import('@ebda/shared');
  return {
    PagesService: { remove: (...a: unknown[]) => remove(...a) },
    canDeletePage: (r: string | undefined, slug: string) =>
      r === 'super_admin' || (r === 'store_admin' && !shared.isProtectedPageSlug(slug)),
  };
});

async function app() {
  const router = (await import('../pages.routes.js')).default as unknown as express.Router;
  const a = express();
  a.use(express.json());
  a.use('/api/v1', router);
  a.use(
    (
      err: { statusCode?: number },
      _q: express.Request,
      res: express.Response,
      _n: express.NextFunction
    ) => res.status(err.statusCode ?? 500).json({})
  );
  return a;
}

beforeEach(() => {
  role = 'store_admin';
  remove.mockReset().mockResolvedValue(undefined);
  audit.mockReset().mockResolvedValue(undefined);
  purge.mockReset();
  logError.mockReset();
});

describe('DELETE /stores/:storeId/pages/:slug', () => {
  it('deletes a custom page, audits it and purges the page tag', async () => {
    const res = await request(await app()).delete('/api/v1/stores/s1/pages/our-story');
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith('s1', 'our-story');
    expect(audit).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith({ tags: ['pages:s1'] });
  });

  it('a failing audit write does not turn the completed delete into an error', async () => {
    audit.mockRejectedValue(new Error('audit down'));
    const res = await request(await app()).delete('/api/v1/stores/s1/pages/our-story');
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith({ tags: ['pages:s1'] });
  });

  it('a standard page answers 403 PAGE_PROTECTED and nothing is deleted or purged', async () => {
    const res = await request(await app()).delete('/api/v1/stores/s1/pages/privacy');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PAGE_PROTECTED');
    expect(remove).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
  });

  it('a delete that fails is an error and is not audited or purged', async () => {
    remove.mockRejectedValue(new Error('db down'));
    const res = await request(await app()).delete('/api/v1/stores/s1/pages/our-story');
    expect(res.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
  });
});
