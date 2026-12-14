// The storefront cookies are ebda-*; the old force-* names are still READ, never written (finding 37).
import { describe, it, expect } from 'vitest';
import {
  DRAFT_COOKIE,
  LANG_COOKIE,
  LEGACY_DRAFT_COOKIE,
  LEGACY_LANG_COOKIE,
  hasNewLangCookie,
  langFromCookieHeader,
  langOnlyCookieHeader,
  readEitherCookie,
} from '../../apps/web/src/lib/cookie-names';
import { storeEdgeKey, parseAllowlist } from '../../apps/web/store-edge-cache';
import { demoEdgeKey } from '../../apps/web/demo-edge-cache';
import { langCookie, reissueLangCookie } from '../../apps/web/edge-html-lang';
import { readMarketingConsentFromCookie } from '../../apps/web/src/lib/consent-cookie';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const ALL = parseAllowlist('all');
const HOST = 'shop-a.ebda.app';
const req = (url: string, cookie?: string) =>
  new Request(url, { headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) } });

describe('cookie names', () => {
  it('new names are ebda-*, old names are the previous ones', () => {
    expect([LANG_COOKIE, DRAFT_COOKIE]).toEqual(['ebda-language', 'ebda-preview-draft']);
    expect([LEGACY_LANG_COOKIE, LEGACY_DRAFT_COOKIE]).toEqual([
      'force-language',
      'force-preview-draft',
    ]);
  });
  it('the new cookie wins, the old one is the fallback', () => {
    const jar = (o: Record<string, string>) => (n: string) =>
      n in o ? { value: o[n] } : undefined;
    expect(readEitherCookie(jar({ 'force-language': 'en' }), LANG_COOKIE, LEGACY_LANG_COOKIE)).toBe(
      'en'
    );
    expect(
      readEitherCookie(
        jar({ 'force-language': 'en', 'ebda-language': 'ar' }),
        LANG_COOKIE,
        LEGACY_LANG_COOKIE
      )
    ).toBe('ar');
    expect(readEitherCookie(jar({}), LANG_COOKIE, LEGACY_LANG_COOKIE)).toBeUndefined();
  });
  it('the language cookie is read from a raw header under either name', () => {
    expect(langFromCookieHeader('a=1; force-language=en')).toBe('en');
    expect(langFromCookieHeader('ebda-language=ar; force-language=en')).toBe('ar');
    expect(langFromCookieHeader('x=1')).toBeUndefined();
    expect(hasNewLangCookie('force-language=ar', 'ar')).toBe(false);
    expect(hasNewLangCookie('ebda-language=ar', 'ar')).toBe(true);
  });
  it('the consent cookie is read under either name', () => {
    const v = encodeURIComponent(JSON.stringify({ marketing: true, v: 1 }));
    for (const name of ['ebda-cookie-consent', 'force-cookie-consent']) {
      Object.defineProperty(globalThis, 'document', {
        value: { cookie: `x=1; ${name}=${v}` },
        configurable: true,
      });
      expect(readMarketingConsentFromCookie()).toBe(true);
      Reflect.deleteProperty(globalThis, 'document');
    }
    Object.defineProperty(globalThis, 'document', { value: { cookie: 'x=1' }, configurable: true });
    expect(readMarketingConsentFromCookie()).toBe(false);
    Reflect.deleteProperty(globalThis, 'document');
  });
});

describe('edge caches treat old and new language cookies alike and never mix visitors', () => {
  it('language-only header: one or both names, a clash or any other cookie decides', () => {
    expect(langOnlyCookieHeader(null)).toBe('');
    expect(langOnlyCookieHeader('force-language=ar')).toBe('ar');
    expect(langOnlyCookieHeader('ebda-language=en')).toBe('en');
    expect(langOnlyCookieHeader('ebda-language=en; force-language=ar')).toBe('en');
    expect(langOnlyCookieHeader('force-language=ar; ebda-language=en')).toBe('en');
    expect(langOnlyCookieHeader('ebda-language=en; x=1')).toBeNull();
    expect(langOnlyCookieHeader('ebda-language=fr')).toBeNull();
    expect(langOnlyCookieHeader('ebda-language=ar; ebda-language=en')).toBeNull();
    expect(langOnlyCookieHeader('ebda-cookie-consent=1')).toBeNull();
  });
  it('store key: old name and new name give the SAME key, the two languages differ, cookie-less differs', () => {
    const k = (c?: string) => storeEdgeKey(req(`https://${HOST}/faq`, c), ALL);
    expect(k('force-language=ar')).toBeTruthy();
    expect(k('force-language=ar')).toBe(k('ebda-language=ar'));
    expect(k('force-language=ar; ebda-language=ar')).toBe(k('ebda-language=ar'));
    expect(k('ebda-language=ar')).not.toBe(k('ebda-language=en'));
    expect(k('force-language=en')).not.toBe(k('ebda-language=ar'));
    expect(k('ebda-language=ar')).not.toBe(k());
    // both names with different values: the app reads the NEW one, so the key follows it
    expect(k('ebda-language=ar; force-language=en')).toBe(k('ebda-language=ar'));
    expect(k('force-language=ar; ebda-language=en')).toBe(k('ebda-language=en'));
    // any other cookie still bypasses
    expect(k('ebda-language=ar; ebda-preview-draft=x')).toBeNull();
    expect(k('force-language=ar; force-cookie-consent=1')).toBeNull();
  });
  it('demo key: old name and new name give the same key; other cookies bypass', () => {
    const d = (c?: string) => demoEdgeKey(req('https://storedemo.ebda.app/', c));
    const base = d('ebda-language=ar');
    expect(base).toBeTruthy();
    expect(d('force-language=ar')).toBe(base);
    expect(d('force-language=en')).not.toBe(base);
    expect(d('force-language=ar; x=1')).toBeNull();
  });
  it('a visitor with only the old cookie is re-issued the NEW one on a shared copy', () => {
    const out = new Response('x', { headers: { 'content-type': 'text/html' } });
    reissueLangCookie(out, req('https://a.ebda.app/ar', 'force-language=ar'), 'ar');
    expect(out.headers.get('set-cookie')).toBe(langCookie('ar'));
    expect(langCookie('ar').startsWith('ebda-language=')).toBe(true);
  });
});

describe('only the new names are written', () => {
  it('no source file writes a force-* storefront cookie', () => {
    for (const f of [
      'apps/web/middleware.ts',
      'apps/web/edge-html-lang.ts',
      'apps/web/src/contexts/LanguageContext.tsx',
      'apps/web/src/contexts/ConsentContext.tsx',
    ]) {
      const src = readFileSync(path.join(ROOT, f), 'utf8');
      expect(src, f).not.toMatch(
        /cookies\.set\(\s*'force-|document\.cookie\s*=\s*[`'"]force-|`force-language=/
      );
    }
  });
});
