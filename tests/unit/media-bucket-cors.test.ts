/**
 * Register row "3D viewer never loads on storefront custom domain". `media.ebda.app` is a bare R2 custom domain: only the bucket
 * CORS rule can answer a merchant custom domain or <slug>.myebda.com (a static list can never name them). The objects are public and
 * fetched WITHOUT credentials, so `*` is correct: it is only forbidden on a credentialed response. This pins the rule so it cannot be
 * narrowed back to one origin, widened to writes, or given credentials. Applied by .github/workflows/cf-media-cors.yml.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const cfg = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../infra/r2/ebda-media.cors.json'), 'utf8')
) as {
  rules: Array<{
    allowed: { origins: string[]; methods: string[]; headers: string[] };
    exposeHeaders: string[];
    maxAgeSeconds: number;
  }>;
};

describe('ebda-media bucket CORS (infra/r2/ebda-media.cors.json)', () => {
  it('has exactly one rule', () => expect(cfg.rules).toHaveLength(1));
  const r = cfg.rules[0];
  it('allows every origin (storefront custom domains are dynamic)', () =>
    expect(r.allowed.origins).toEqual(['*']));
  it('allows reads only: GET and HEAD, never a write method', () =>
    expect([...r.allowed.methods].sort()).toEqual(['GET', 'HEAD']));
  it('allows the Range request header', () => expect(r.allowed.headers).toEqual(['Range']));
  it('exposes the headers model-viewer needs', () =>
    expect([...r.exposeHeaders].sort()).toEqual(
      ['Accept-Ranges', 'Content-Length', 'Content-Range', 'ETag'].sort()
    ));
  it('never carries credentials, anywhere ("*" is only valid without them)', () => {
    const text = readFileSync(
      path.resolve(__dirname, '../../infra/r2/ebda-media.cors.json'),
      'utf8'
    );
    expect(text.toLowerCase()).not.toContain('credential');
  });
  it('caches the preflight for a day', () => expect(r.maxAgeSeconds).toBe(86400));
});
