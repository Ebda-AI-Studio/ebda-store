/** Ruling LEGAL-FINAL-1130 (G20): accounts.ebda.app sign-in and sign-up link the platform Terms and Privacy. */
import { describe, it, expect } from 'vitest';
import { renderSignInPage, SIGN_IN_CSS } from '../src/sign-in-page';
import { renderSignupPage } from '../src/signup-page';

const RET = 'https://store.ebda.app/';
const CHAT = 'https://wa.ebda.app/';

describe('accounts legal links', () => {
  it.each([
    ['ar', 'https://ebda.app/terms/', 'https://ebda.app/privacy/'],
    ['en', 'https://ebda.app/en/terms/', 'https://ebda.app/en/privacy/'],
  ] as const)('%s: sign-in and sign-up render both links (new tab)', (lang, terms, privacy) => {
    const pages = [
      renderSignInPage({ lang, product: 'studio', returnTo: RET }),
      renderSignupPage({ lang, returnTo: CHAT }),
    ];
    for (const html of pages) {
      expect(html).toContain(`<a href="${terms}" target="_blank" rel="noopener noreferrer">`);
      expect(html).toContain(`<a href="${privacy}" target="_blank" rel="noopener noreferrer">`);
    }
    expect(SIGN_IN_CSS).toContain('nav.legal a');
  });
});
