/**
 * "Open your store" on an English page opens the English sign-up: the link carries lang=en and the admin middleware turns it
 * into the display language. Only ar or en is taken from a link, only on /signup, and nothing about the session changes.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { SiteLink } from '../../apps/marketing/src/components/SiteLink';
import { middleware } from '../../apps/admin/src/middleware';

const href = (to: string, locale: 'ar' | 'en') =>
  /href="([^"]*)"/
    .exec(
      renderToStaticMarkup(
        <SiteLink href={to} locale={locale}>
          x
        </SiteLink>
      )
    )![1]
    .replace(/&amp;/g, '&');

describe('the link', () => {
  const signup = 'https://store.ebda.app/signup';

  it('carries the language from an English page and keeps what it already had', () => {
    expect(href(signup, 'en')).toBe(`${signup}?lang=en`);
    expect(href(`${signup}?plan=growth&interval=year`, 'en')).toBe(
      `${signup}?plan=growth&interval=year&lang=en`
    );
  });

  it('is unchanged on an Arabic page, for log-in and for every other address', () => {
    expect(href(signup, 'ar')).toBe(signup);
    for (const to of ['https://store.ebda.app/login', 'https://example.com/signup', '/en/'])
      expect(href(to, 'en')).toBe(to);
  });
});

describe('the sign-up page', () => {
  const visit = (path: string, cookie = '') =>
    middleware(
      new NextRequest(`https://store.ebda.app${path}`, { headers: cookie ? { cookie } : {} })
    );

  it('takes the language from the link once, then drops it from the address and keeps the rest', () => {
    const res = visit(
      '/signup?lang=en&plan=growth&interval=year&utm_source=site',
      'admin-lang=ar; ebda-session=1'
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://store.ebda.app/signup?plan=growth&interval=year&utm_source=site'
    );
    expect(res.headers.get('set-cookie')).toContain('admin-lang=en');
    expect(res.headers.get('set-cookie')).not.toContain('ebda-session');
  });

  it('lets a later choice of language stand: the button saves a cookie and reloads that address', () => {
    const first = visit('/signup?lang=en&plan=growth&interval=year');
    const after = new URL(first.headers.get('location')!);
    const reload = visit(`${after.pathname}${after.search}`, 'admin-lang=ar');
    expect(reload.headers.get('set-cookie')).toBeNull();
    expect(reload.headers.get('location')).toBeNull();
  });

  it('takes nothing but ar or en, and only on /signup', () => {
    for (const path of ['/signup?lang=fr', '/signup?lang=en%3B%20x', '/signup', '/login?lang=en']) {
      const res = visit(path, 'admin-lang=ar');
      expect(res.headers.get('set-cookie'), path).toBeNull();
      expect(res.headers.get('location'), path).toBeNull();
    }
  });
});
