import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAGE_NOT_READY_PATH,
  formFieldRedirect,
  isFormFieldParam,
  pageNotReadyResponse,
  scrubSentryEvent,
  urlCarriesSensitiveQuery,
} from '../../packages/shared/src/utils';

/**
 * Forms wait for the page to be ready: a form a person fills in about themselves is a `ReadyForm` (packages/ui). A plain `<form>` is
 * only for the files below. Adding one? Use ReadyForm. The list may shrink, never grow, unless the form is a search or a filter.
 */
const root = path.resolve(__dirname, '../..');
const PLAIN_FORMS: Record<'searchOrFilter' | 'noNamedField' | 'signedInAdmin', RegExp[]> = {
  searchOrFilter: [
    /^apps\/web\/src\/components\/ui\/Sheet\.tsx$/,
    /^apps\/web\/src\/templates\/(base|dahab)\/Header\.tsx$/,
  ],
  // Their fields have no `name`, so a browser has nothing to send. The second test keeps it that way. None is in the server's
  // HTML: the account pages show a loading state first, the returns form needs a signed-in shopper, the product review form
  // opens on a tap, and the password confirm and passkeys boxes sit inside the account pages. A form that IS in the server's
  // HTML must be a ReadyForm, or an early send reloads the page, loses what was typed and drops the link's own token.
  noNamedField: [
    /^apps\/web\/src\/app\/account\/(addresses\/AddressesClient|profile\/ProfileClient|settings\/SettingsClient|wholesale\/WholesaleClient)\.tsx$/,
    /^apps\/web\/src\/app\/returns\/ReturnsClient\.tsx$/,
    /^apps\/web\/src\/components\/(ConfirmPassword|PasskeysCard|ReviewSection)\.tsx$/,
  ],
  // Drawn by the script after the session is known (tests/builder-e2e/forms-ready.e2e.ts checks the server's HTML).
  signedInAdmin: [
    /^apps\/admin\/src\/app\/(account|billing-events|onboarding|stores|users)\//,
    /^apps\/admin\/src\/components\/(account|assistant|auth|instapay|mobile|support)\//,
  ],
};

const files = execFileSync(
  'git',
  ['ls-files', 'apps/admin', 'apps/web', 'apps/orders', 'packages/ui'],
  {
    cwd: root,
    encoding: 'utf8',
  }
)
  .split('\n')
  .filter(f => f.endsWith('.tsx') && !f.includes('.test.'));
const code = (f: string) =>
  readFileSync(path.join(root, f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
const forms = files
  .flatMap(file =>
    code(file)
      .split(/<form(?=[\s>])/)
      .slice(1)
      .map(rest => ({ file, body: rest.split('</form>')[0] ?? '' }))
  )
  .filter(f => f.file !== 'packages/ui/src/components/ReadyForm.tsx');

describe('forms wait for the page to be ready', () => {
  it('finds the plain forms it is meant to check', () => {
    expect(forms.length).toBeGreaterThan(10);
  });

  it('uses ReadyForm outside the listed files', () => {
    const allowed = Object.values(PLAIN_FORMS).flat();
    expect(forms.map(f => f.file).filter(f => !allowed.some(re => re.test(f)))).toEqual([]);
  });

  // Enter in a form with one box and no send button sends it anyway; a disabled send button, seen or not, stops that.
  it('gives the search boxes without a visible button a hidden one that waits', () => {
    for (const f of [
      'apps/web/src/app/products/ProductsFilterSidebar.tsx',
      'apps/web/src/components/StoreNotFoundBody.tsx',
    ]) {
      expect(code(f), f).toMatch(/<ReadySubmit hidden\b/);
      expect(code(f), f).toMatch(/<ReadyForm searchOnly\b/);
    }
  });

  it('has no private named field in a plain form of the shop', () => {
    const named = forms
      .filter(f => f.file.startsWith('apps/web/'))
      .flatMap(f =>
        Array.from(f.body.matchAll(/\sname=(?:"([^"]+)"|\{([^}]*)\})/g), m => ({
          file: f.file,
          name: m[1] ?? `{${m[2]}}`,
        }))
      )
      .filter(
        f =>
          isFormFieldParam(f.name) ||
          (f.name.startsWith('{') && !PLAIN_FORMS.searchOrFilter.some(re => re.test(f.file)))
      );
    expect(named).toEqual([]);
  });
});

describe('a page address without form fields', () => {
  const ask = (url: string, method = 'GET', keep?: string[]) => {
    const u = new URL(url);
    return formFieldRedirect({ method, url, nextUrl: u }, keep);
  };

  it('redirects to the same page and keeps the other parameters', () => {
    const res = ask('https://shop.example/auth/login?email=x&password=y&returnTo=%2Fcart');
    expect(res?.status).toBe(303);
    expect(res?.headers.get('location')).toBe('https://shop.example/auth/login?returnTo=%2Fcart');
  });

  it('leaves links alone: token, code, search, and email on the pages our emails open', () => {
    expect(ask('https://shop.example/auth/reset-password?token=t')).toBeNull();
    expect(ask('https://shop.example/search?q=a&code=b')).toBeNull();
    const keep = ['/reset-password'];
    expect(ask('https://a.example/reset-password?email=x', 'GET', keep)).toBeNull();
    expect(
      ask('https://a.example/reset-password?email=x&password=y', 'GET', keep)?.headers.get(
        'location'
      )
    ).toBe('https://a.example/reset-password');
  });

  it('is masked in reports and keeps ad pixels off', () => {
    const url = 'https://shop.example/x?firstName=Aaa&address=Bbb&password=Ccc&page=2';
    const out = JSON.stringify(scrubSentryEvent({ request: { url } }));
    expect(out).not.toMatch(/Aaa|Bbb|Ccc/);
    expect(out).toContain('page=2');
    expect(urlCarriesSensitiveQuery('?password=1')).toBe(true);
    expect(urlCarriesSensitiveQuery('?page=2')).toBe(false);
  });
});

describe('the page a form reaches before the script runs', () => {
  it('answers without reading the body and links back to the same host only', async () => {
    const post = (referer: string) =>
      new Request(`https://shop.example${PAGE_NOT_READY_PATH}`, {
        method: 'POST',
        body: new URLSearchParams({ password: 'Ccc' }),
        headers: { referer, host: 'shop.example', 'accept-language': 'en' },
      });
    const request = post('https://shop.example/auth/login?email=Aaa&a="><b>');
    const res = pageNotReadyResponse(request);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(request.bodyUsed).toBe(false);
    expect(html).toContain('href="/auth/login');
    expect(html).not.toMatch(/Aaa|Ccc|"><b>/);
    expect(await pageNotReadyResponse(post('https://other.example/x')).text()).toContain(
      'href="/"'
    );
  });
});
