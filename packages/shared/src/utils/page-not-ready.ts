/**
 * Shared half of `ReadyForm` (packages/ui): where a form goes when it is sent before the page's script runs, what the person reads
 * there, and which names are form fields and therefore never belong in a page address. Pure, no framework import: the admin, web and
 * orders middleware and route handlers, the accounts Worker and the maskers (`sentry-url-scrub.ts`) all read this file.
 */
export const PAGE_NOT_READY_PATH = '/api/page-not-ready';

export const PAGE_NOT_READY_COPY = {
  ar: {
    title: 'الصفحة ماكملتش تحميل',
    sent: 'ماوصلناش أي حاجة من اللي كتبتها. ارجع للصفحة، استنى لحد ما تحمّل كلها، وبعدين ابعت تاني.',
    back: 'ارجع للصفحة',
    waiting:
      'الصفحة لسه بتحمّل، والزرار هيشتغل لما تخلص. لو فضلت كده، اتأكد من الإنترنت وحمّل الصفحة من جديد.',
    waitingSearch:
      'الصفحة لسه بتحمّل، والبحث هيشتغل لما تخلص. لو فضلت كده، اتأكد من الإنترنت وحمّل الصفحة من جديد.',
    noScript:
      'الصفحة دي محتاجة JavaScript عشان تشتغل. شغّله من إعدادات المتصفح وحمّل الصفحة من جديد.',
  },
  en: {
    title: 'The page did not finish loading',
    sent: 'We did not receive anything you typed. Go back, wait until the page has loaded, then send it again.',
    back: 'Back to the page',
    waiting:
      'The page is still loading, and the button will work when it is done. If this does not change, check your connection and reload the page.',
    waitingSearch:
      'The page is still loading, and search will work when it is done. If this does not change, check your connection and reload the page.',
    noScript:
      'This page needs JavaScript to work. Turn it on in your browser settings and reload the page.',
  },
} as const;

/** Lower-case, without separators: `confirmPassword`, `confirm_password` and `confirm-password` are one name. */
const FORM_FIELD_NAMES = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'passwordconfirm',
  'passwordconfirmation',
  'otp',
  'mfacode',
  'backupcode',
  'email',
  'customeremail',
  'guestemail',
  'phone',
  'phonenumber',
  'customerphone',
  'guestphone',
  'alternatephone',
  'whatsapp',
  'name',
  'firstname',
  'lastname',
  'fullname',
  'customername',
  'recipientname',
  'address',
  'addressline1',
  'addressline2',
  'street',
  'building',
  'apartment',
  'landmark',
  'nationalid',
  'taxid',
  'companysite',
  'acceptedlegal',
  'rememberme',
]);

/** True for the name of a field a person fills in about themselves. `token`, `code`, `q` and filters are not in it: links use them. */
export function isFormFieldParam(key: string): boolean {
  const base = key.split('[')[0] ?? '';
  return FORM_FIELD_NAMES.has(base.toLowerCase().replace(/[-_.\s]/g, ''));
}

/** The query string without form fields, or null when there was nothing to remove. Values are never read. */
function searchWithoutFormFields(search: string): string | null {
  const params = new URLSearchParams(search);
  const drop = Array.from(new Set(params.keys())).filter(isFormFieldParam);
  if (drop.length === 0) return null;
  for (const key of drop) params.delete(key);
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}

/**
 * For the first line of a middleware: a page address that carries form fields (an old history entry) is answered with a redirect to
 * the same page without them, so no script, pixel or error report on the page ever sees them. Null = nothing to do.
 * `emailLinkPaths`: pages our own emails open with `?email=`; there an address whose only form field is `email` is left alone.
 */
export function formFieldRedirect(
  request: { method: string; url: string; nextUrl: { pathname: string; search: string } },
  emailLinkPaths: readonly string[] = []
): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const { pathname, search } = request.nextUrl;
  const clean = searchWithoutFormFields(search);
  if (clean === null) return null;
  if (emailLinkPaths.includes(pathname)) {
    const fields = Array.from(new URLSearchParams(search).keys()).filter(isFormFieldParam);
    if (fields.every(key => key === 'email')) return null;
  }
  // Absolute (Next refuses a relative Location from middleware), same host, same path.
  const target = new URL(request.url);
  target.search = clean;
  return new Response(null, {
    status: 303,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

const escapeAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page to go back to: the path of a same-host Referer, without form fields; otherwise the start page. */
function backHref(request: Request): string {
  try {
    const from = new URL(request.headers.get('referer') ?? '');
    const host = request.headers.get('host') ?? new URL(request.url).host;
    if (from.host !== host || from.pathname === PAGE_NOT_READY_PATH) return '/';
    const search = searchWithoutFormFields(from.search) ?? from.search;
    return `/${from.pathname.replace(/^[/\\]+/, '')}${search}`;
  } catch {
    return '/';
  }
}

/** The answer at PAGE_NOT_READY_PATH, for every method. It never reads the body and logs nothing. */
export function pageNotReadyResponse(request: Request): Response {
  const arFirst = !/^\s*en/i.test(request.headers.get('accept-language') ?? '');
  const href = escapeAttr(backHref(request));
  const block = (lang: 'ar' | 'en') => {
    const c = PAGE_NOT_READY_COPY[lang];
    return `<section lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><h1>${c.title}</h1><p>${c.sent}</p><p><a href="${href}">${c.back}</a></p></section>`;
  };
  const [first, second] = arFirst ? (['ar', 'en'] as const) : (['en', 'ar'] as const);
  const html = `<!doctype html><html lang="${first}" dir="${first === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${PAGE_NOT_READY_COPY[first].title}</title><style>body{margin:0;padding:2rem 1rem;font:16px/1.7 system-ui,sans-serif;color:#14161c;background:#fff}section{max-width:32rem;margin:0 auto 2.5rem}h1{font-size:1.25rem}a{display:inline-flex;align-items:center;min-height:44px;color:inherit;font-weight:600}</style></head><body>${block(first)}${block(second)}</body></html>`;
  return new Response(request.method === 'HEAD' ? null : html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
