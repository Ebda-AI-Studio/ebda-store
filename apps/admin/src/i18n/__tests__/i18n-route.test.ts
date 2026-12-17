import { describe, expect, it } from 'vitest';
import { GET } from '@/app/api/i18n/route';
import ar from '../messages/ar.json';

const call = (qs: string) => GET(new Request(`https://store.test/api/i18n?${qs}`));

describe('GET /api/i18n', () => {
  it('returns exactly the asked namespaces, cached for good when the build hash is given', async () => {
    const res = await call('l=ar&n=nav,common&v=abc123');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('immutable');
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['common', 'nav']);
    expect(body.nav).toEqual((ar as Record<string, unknown>).nav);
  });

  it('without a hash it is only cached briefly', async () => {
    const res = await call('l=en&n=nav');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('refuses an unknown language, no namespaces, too many, or a namespace that does not exist', async () => {
    expect((await call('l=fr&n=nav')).status).toBe(400);
    expect((await call('l=ar')).status).toBe(400);
    expect(
      (await call(`l=ar&n=${Array.from({ length: 61 }, (_, i) => `n${i}`).join(',')}`)).status
    ).toBe(400);
    expect((await call('l=ar&n=nav,notANamespace')).status).toBe(404);
    // Names every object has are not namespaces.
    for (const n of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect((await call(`l=ar&n=nav,${n}`)).status, n).toBe(404);
    }
  });
});
