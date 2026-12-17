/**
 * A pre-#1499 iOS bundle posts the literal "undefined" as its refresh token (see presentedBodyToken, lib/relay-migration.ts).
 * POST /auth/refresh reads that as NO body token, and the refresh rate-limit key must read it the same way: the shopper is
 * keyed by their own cookie, not lumped into the shared per-IP `anon` bucket (120 per 15 min behind carrier NAT).
 * It must not become a way to dodge the limiter: the key is exactly the one an empty body gets, and an unverifiable value
 * still lands in `anon`. Executes the key function (the limiters are disabled under vitest, see refresh-limiter-bucket.test.ts).
 */
import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { refreshLimiterKey } from '@api/middleware/security';

const mk = (body: unknown, cookies: Record<string, string>) =>
  ({ ip: '203.0.113.7', body, cookies }) as unknown as Request;

const cookieFor = (sub: string) =>
  jwt.sign({ type: 'refresh' }, process.env.JWT_SECRET as string, {
    algorithm: 'HS256',
    issuer: 'ebda-api',
    audience: 'ebda-app',
    subject: sub,
    expiresIn: '365d',
  });

describe('refreshLimiterKey and the old-bundle sentinel', () => {
  it.each(['undefined', 'null'])(
    'body "%s" + the live cookie is keyed like an empty body (the shopper own bucket)',
    literal => {
      const refresh_token = cookieFor('user-a');
      const empty = refreshLimiterKey(mk({}, { refresh_token }));
      expect(refreshLimiterKey(mk({ refreshToken: literal }, { refresh_token }))).toBe(empty);
      expect(empty).not.toBe(refreshLimiterKey(mk({}, {})));
    }
  );

  it('two shoppers on one IP stay in different buckets even when both post the sentinel', () => {
    const a = refreshLimiterKey(
      mk({ refreshToken: 'undefined' }, { refresh_token: cookieFor('a') })
    );
    const b = refreshLimiterKey(
      mk({ refreshToken: 'undefined' }, { refresh_token: cookieFor('b') })
    );
    expect(a).not.toBe(b);
  });

  it('no way to dodge: with no cookie the sentinel stays in the shared anonymous bucket, and garbage keeps its old key', () => {
    const anon = refreshLimiterKey(mk({}, {}));
    expect(refreshLimiterKey(mk({ refreshToken: 'undefined' }, {}))).toBe(anon);
    expect(
      refreshLimiterKey(mk({ refreshToken: 'x.y.z' }, { refresh_token: cookieFor('a') }))
    ).toBe(anon);
  });
});
