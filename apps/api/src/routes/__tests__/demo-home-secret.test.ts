/**
 * Ruling DEMO-REGEN-1: the demo operator channel (home + images) is dead unless DEMO_SEED_TOKEN is a 24+ char Worker secret:
 * every path answers 404 with the secret unset, 403 for a short secret, with a wrong or missing bearer, and never reaches the store layer.
 */
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

const touched = vi.fn();
vi.mock('@ebda/database', () => ({ runInStoreScope: (...a: unknown[]) => (touched(), a) }));
vi.mock('../../lib/definer', () => ({ storeIdBySlug: (...a: unknown[]) => (touched(), a) }));
vi.mock('../../lib/repo-factory', () => ({
  storeRepo: (...a: unknown[]) => (touched(), a),
  storeWriter: (...a: unknown[]) => (touched(), a),
}));
vi.mock('../../services/page-builder.service', () => ({}));
vi.mock('../../lib/demo-store', () => ({ clearDemoStoreCache: () => undefined }));
vi.mock('../../lib/logger', () => ({ default: { warn: () => undefined, info: () => undefined } }));

async function app() {
  // NodeNext types a default export of a CJS-style module as the namespace; the runtime value is the express Router.
  const router = (await import('../demo-home.routes.js')).default as unknown as express.Router;
  const a = express();
  a.use(express.json());
  a.use('/internal/demo-home', router);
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
const PATHS: Array<['get' | 'put', string]> = [
  ['get', '/internal/demo-home/storedemo-souq'],
  ['put', '/internal/demo-home/storedemo-souq'],
  ['get', '/internal/demo-home/storedemo-souq/images'],
  ['put', '/internal/demo-home/storedemo-souq/images'],
];
afterEach(() => {
  delete process.env.DEMO_SEED_TOKEN;
  touched.mockClear();
});

describe('demo-home operator channel secret gate', () => {
  it.each(PATHS)(
    '%s %s answers 404 when DEMO_SEED_TOKEN is unset, and 403 (never accepted) when it is shorter than 24 chars',
    async (m, p) => {
      const a = await app();
      expect((await request(a)[m](p).set('authorization', 'Bearer x'.repeat(5))).status).toBe(404);
      process.env.DEMO_SEED_TOKEN = 'short';
      expect((await request(a)[m](p).set('authorization', 'Bearer short')).status).toBe(403);
      expect(touched).not.toHaveBeenCalled();
    }
  );
  it.each(PATHS)(
    '%s %s answers 403 for a missing or wrong bearer and never reads a store',
    async (m, p) => {
      process.env.DEMO_SEED_TOKEN = 'a'.repeat(40);
      const a = await app();
      expect((await request(a)[m](p)).status).toBe(403);
      expect(
        (
          await request(a)
            [m](p)
            .set('authorization', `Bearer ${'b'.repeat(40)}`)
        ).status
      ).toBe(403);
      expect(touched).not.toHaveBeenCalled();
    }
  );
});
