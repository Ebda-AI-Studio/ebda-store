import { storefrontOrigin } from '@ebda/shared';

/**
 * The absolute storefront link of an account email (verify, reset, magic link): the STORE's own origin (custom domain or
 * `<slug>.ebda.app`, never the platform `WEB_URL`, which serves no store) + the language prefix of the language the email is
 * written in (`/en/auth/...`), so the link opens the page in the language of the mail. Ruling LOCALE-PATHS-4.
 *
 * The storefront serves `/ar|/en` for every store while `STOREFRONT_LOCALE_PATHS` is not `false` (cf-web-deploy default `true`;
 * `false` is its rollback). Mirror that rollback here: set the same variable on the API Worker and links drop the prefix.
 */
/** The store origin + language prefix, the base the email templates append `/auth/login`, `/products`, `/checkout` to. */
export function storefrontBase(
  store: { slug: string; domain?: string | null },
  lang: 'en' | 'ar',
  env: Record<string, string | undefined> = process.env
): string {
  return `${storefrontOrigin(store)}${env.STOREFRONT_LOCALE_PATHS !== 'false' ? `/${lang}` : ''}`;
}

/** Query keys that carry a one-time sign-in credential: never allowed in a mailed URL's query (see `emailedTokenPath`). */
const CREDENTIAL_QUERY_KEYS = new Set(['token', 'code', 'otp', 'key']);

/**
 * The storefront path of an emailed one-time link (`/auth/verify-email`, `/auth/reset-password`) with its token in the
 * #fragment. A query string reaches the server's access log, analytics pageviews and the Referer header of the next click;
 * a fragment never leaves the browser (the owner links already work this way). The page reads the fragment first and still
 * accepts a `?token=` from a link mailed before this change until that link expires.
 */
export function emailedTokenPath(page: `/${string}`, token: string): string {
  return `${page}#token=${encodeURIComponent(token)}`;
}

export function storefrontAuthLink(
  store: { slug: string; domain?: string | null },
  lang: 'en' | 'ar',
  pathAndQuery: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (!pathAndQuery.startsWith('/') || pathAndQuery.startsWith('//'))
    throw new Error('storefrontAuthLink: path must be a single-slash storefront path');
  // The one place every storefront account mail link is built: refuse a credential in the query here, so no caller can
  // put one back (use `emailedTokenPath`, which writes it in the fragment).
  const queryPart = pathAndQuery.split('#')[0]!.split('?')[1];
  if (queryPart !== undefined) {
    for (const key of new URLSearchParams(queryPart).keys()) {
      if (CREDENTIAL_QUERY_KEYS.has(key.toLowerCase()))
        throw new Error(
          'storefrontAuthLink: a sign-in token must travel in the #fragment, not the query'
        );
    }
  }
  return `${storefrontBase(store, lang, env)}${pathAndQuery}`;
}

/**
 * Where a shopper returns after paying (success, failure) when the API, not the page, names the URL: the store's own origin
 * in the shopper's language. The platform `WEB_URL` serves no store (measured 2026-11-11: `store.ebda.app/checkout/success` is a 404).
 */
export function storefrontReturnUrls(
  store: { slug: string; domain?: string | null },
  lang: 'en' | 'ar',
  env: Record<string, string | undefined> = process.env
): { callbackUrl: string; errorUrl: string } {
  return {
    callbackUrl: storefrontAuthLink(store, lang, '/checkout/success', env),
    errorUrl: storefrontAuthLink(store, lang, '/checkout/error', env),
  };
}
