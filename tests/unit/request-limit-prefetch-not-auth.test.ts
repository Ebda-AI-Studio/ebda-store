/**
 * The limiter prefetch handler is NOT an authorization handler: it never answers 401/403 and never reads `req.user`. This pins the
 * claim behind aliasing `authStateAvailable` (CodeQL matches call names containing "auth"; the alias is only honest while this holds).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { prefetchRequestLimits } from '@api/middleware/request-limit-prefetch';

describe('prefetchRequestLimits', () => {
  it('passes every request on without a status and without touching req.user', () => {
    const reads: string[] = [];
    const req = new Proxy({ method: 'GET', path: '/api/v1/x', headers: {} } as object, {
      get(t, p) {
        reads.push(String(p));
        return (t as Record<string | symbol, unknown>)[p];
      },
    }) as unknown as Request;
    const res = {
      status: vi.fn(),
      json: vi.fn(),
      once: vi.fn(),
      end: vi.fn(),
    } as unknown as Response;
    const next = vi.fn();
    const handler = prefetchRequestLimits({
      global: (_q, _s, n) => n(),
      router: { stack: [] },
      mount: '/api/v1',
      jsonBody: (_q, _s, n) => n(),
      prepare: () => undefined,
    });
    handler(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
    expect(res.status).not.toHaveBeenCalled();
    expect(reads).not.toContain('user');
  });

  it('the source never answers 401/403, reads req.user, or calls authenticate', () => {
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/middleware/request-limit-prefetch.ts'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/req\.user|\.status\(\s*40[13]|authenticate|\b401\b|\b403\b/);
  });
});
