import { describe, expect, it } from 'vitest';
import { GET } from '@/app/api/i18n/route';
import ar from '../messages/ar.json';
import { I18N_VERSION } from '../route-messages';

const call = (qs: string) => GET(new Request(`https://store.test/api/i18n?${qs}`));

describe('GET /api/i18n', () => {
  it('returns exactly the asked namespaces, cached for good when the hash is THIS build', async () => {
    const res = await call(`l=ar&n=nav,common&v=${I18N_VERSION}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('x-i18n-version')).toBe(I18N_VERSION);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['common', 'nav']);
    expect(body.nav).toEqual((ar as Record<string, unknown>).nav);
  });

  it('a hash that is not this build (a deploy rolling out, an old tab) is never cached', async () => {
    const res = await call('l=ar&n=nav&v=some-other-build');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    // the client compares this with the hash it asked for and keeps nothing on a mismatch
    expect(res.headers.get('x-i18n-version')).toBe(I18N_VERSION);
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
