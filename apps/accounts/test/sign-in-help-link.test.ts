/** Register row «HELP LINK ON SIGN-UP AND SIGN-IN»: the sign-in page help link opens the help article, not a mail program. */
import { describe, it, expect } from 'vitest';
import { renderSignInPage } from '../src/sign-in-page';

describe('sign-in help link', () => {
  it.each([
    ['ar', 'https://help.ebda.app/account-security/'],
    ['en', 'https://help.ebda.app/en/account-security/'],
  ] as const)('%s: points at the help article, not a mail program', (lang, url) => {
    const html = renderSignInPage({ lang, product: 'studio', returnTo: 'https://store.ebda.app/' });
    expect(html).toContain(`<a href="${url}">`);
    expect(html).not.toMatch(/href="mail/);
  });
});
