import { describe, expect, it } from 'vitest';
import { pageBlockedForPixels, urlCarriesPixelBlockedQuery } from './pixel-url-guard';

const page = (url: string) => {
  const u = new URL(url);
  return pageBlockedForPixels({ pathname: u.pathname, search: u.search, hash: u.hash });
};

describe('pageBlockedForPixels (pixels and analytics stay off the emailed sign-in pages)', () => {
  const HOSTS = ['https://ameliaaurum.com', 'https://amelia.ebda.app']; // custom domain and <slug>.ebda.app
  describe.each(HOSTS)('%s', host => {
    it.each([
      '/en/auth/reset-password#token=abc',
      '/ar/auth/verify-email#token=abc',
      '/auth/reset-password#token=abc',
      '/auth/verify-email?token=abc',
      // the page itself, whatever the address bar holds (the token is taken out of it on load)
      '/en/auth/reset-password',
      '/ar/auth/verify-email',
      // a credential in the fragment of any page
      '/en/products/x#code=482913',
      '/en/products/x#token=abc',
      '/en/products/x#otp=1',
      '/en/products/x#a=1&token=abc',
    ])('blocks %s', path => {
      expect(page(`${host}${path}`)).toBe(true);
    });

    it.each([
      '/en/products/x#reviews',
      '/en/products/x#section=top',
      '/en/cart',
      '/ar/auth/login',
      '/en/products/x?sort=new',
    ])('allows %s', path => {
      expect(page(`${host}${path}`)).toBe(false);
    });
  });
});

describe('urlCarriesPixelBlockedQuery', () => {
  it.each([
    '?q=01012345678',
    '?search=x',
    '?email=a%40b.com',
    '?phone=010',
    '?token=abc',
    '?restore=abc',
    '?waToken=abc',
    '?Q=x',
    '?sort=newest&q=x',
    '?q[]=x',
  ])('blocks %s', search => {
    expect(urlCarriesPixelBlockedQuery(search)).toBe(true);
    expect(urlCarriesPixelBlockedQuery(new URLSearchParams(search))).toBe(true);
  });

  it.each(['', '?', '?sort=newest', '?category=abc&page=2', '?ref=partner', '?utm_source=meta'])(
    'allows %s',
    search => {
      expect(urlCarriesPixelBlockedQuery(search)).toBe(false);
    }
  );

  it('allows null', () => {
    expect(urlCarriesPixelBlockedQuery(null)).toBe(false);
  });
});
