/**
 * UIUX B1 product guards (F3 / F5 / B1.2 / B1.4): the four auth routes render AuthShell, the lockup is one line,
 * the copy uses ONE vocabulary (the glossary "Never" column), and the cookie bar cannot appear on auth routes.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

describe('F3: the four auth routes use AuthShell', () => {
  for (const route of ['login', 'signup', 'forgot-password', 'reset-password']) {
    it(`/${route} imports and renders AuthShell, not PublicShell`, () => {
      const src = read(`app/${route}/page.tsx`);
      expect(src).toMatch(/import \{ AuthShell \} from '@\/components\/auth\/AuthShell'/);
      expect(src).toContain('<AuthShell');
      expect(src).not.toContain('PublicShell');
    });
  }
});

describe('B1.1: shell details', () => {
  it('the title carries the brief 44px leading with a class that exists, the panel is empty until the product is known, and the night/cream come from foundation tokens', () => {
    const shell = read('components/auth/AuthShell.tsx');
    expect(shell).toContain('leading-[44px]');
    expect(shell).not.toContain('leading-11');
    expect(shell).toContain('product === null ? null');
    const panel = read('app/login/_components/NileSidePanel.tsx');
    expect(panel).toContain('--ebda-night');
    expect(panel).toContain('--ebda-cream');
    expect(panel).not.toMatch(/#[0-9A-Fa-f]{6}/);
  });
});

describe('B1.2: the lockup', () => {
  it('is one line (nowrap), the mark + product name only, and links to the marketing site', () => {
    const src = read('components/SignInBrand.tsx');
    expect(src).toContain('whitespace-nowrap');
    expect(src).toContain('BRAND_MARKETING_URL');
    expect(src).not.toMatch(/shortName(Ar|En)/);
  });
});

/** Mirror of ebda-foundation `glossaryIssues` (G8, design/copy-glossary.md); the store sync will replace this with the real guard. */
const BANNED: Array<{ phrase: string; exact?: true }> = [
  { phrase: 'كلمة المرور' },
  { phrase: 'الباسورد' },
  { phrase: 'البريد الإلكتروني' },
  { phrase: 'عنوان البريد الإلكتروني' },
  { phrase: 'رقم الهاتف' },
  { phrase: 'الجوال' },
  { phrase: 'سجّل الدخول' },
  { phrase: 'الدخول', exact: true },
  { phrase: 'أنشئ متجرك' },
  { phrase: 'إنشاء حسابي' },
  { phrase: 'العودة لتسجيل الدخول' },
  { phrase: 'رجوع لتسجيل الدخول' },
  { phrase: 'لديك حساب بالفعل؟' },
  { phrase: 'رابط الاسترجاع' },
  { phrase: 'رابط' },
  { phrase: 'جارٍ' },
  { phrase: 'أدخل' },
  { phrase: 'يرجى' },
  { phrase: 'كلمتا السر غير متطابقتين' },
  { phrase: 'تذكّر بريدي الإلكتروني' },
  { phrase: 'أدخل كلمة المرور' },
  { phrase: 'أنشئ كلمة مرور' },
];
const MARKS = /[ً-ٰٟـ]/g;
const norm = (s: string) => s.replace(MARKS, '').replace(/\s+/g, ' ').trim();
const AR = '\\u0600-\\u06FF';
const CLITIC = '(?:[\\u0648\\u0628\\u0644]{0,2})(?:\\u0627\\u0644)?';
const ESC = /[.*+?^${}()|[\]\\]/g;
function bannedIn(value: string): string[] {
  const v = norm(value);
  return BANNED.filter(b => {
    const p = norm(b.phrase);
    return b.exact
      ? v === p
      : new RegExp(`(?<![${AR}])${CLITIC}${p.replace(ESC, '\\$&')}(?![${AR}])`).test(v);
  }).map(b => b.phrase);
}
/** The admin messages nest the glossary scopes: login/forgot/reset live under `auth`, signup (+ its `sent` screen) under `onboarding`. */
const SCOPES = [
  'auth.login',
  'auth.forgot',
  'auth.reset',
  'auth.passwordRules',
  'onboarding.signup',
];
function walk(node: unknown, path: string[], out: Array<[string, string]>) {
  if (typeof node === 'string') out.push([path.join('.'), node]);
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) walk(v, [...path, k], out);
}

describe('B1.4: one vocabulary (G8, the glossary Never column)', () => {
  it('the guard mirror catches a banned variant and spares the allowed ones', () => {
    expect(bannedIn('أدخل كلمة المرور')).toEqual(expect.arrayContaining(['أدخل', 'كلمة المرور']));
    expect(bannedIn('تسجيل الدخول')).toEqual([]);
    expect(bannedIn('الدخول')).toEqual(['الدخول']);
    expect(bannedIn('ابعت اللينك')).toEqual([]);
  });
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}.json: no "never" string inside the auth + signup namespaces`, () => {
      const messages = JSON.parse(read(`i18n/messages/${lang}.json`));
      const all: Array<[string, string]> = [];
      walk(messages, [], all);
      const hits = all
        .filter(([path]) => SCOPES.some(s => path === s || path.startsWith(`${s}.`)))
        .flatMap(([path, value]) => bannedIn(value).map(b => `${lang}:${path}: "${b}"`));
      expect(hits).toEqual([]);
    });
  }
  it('the glossary strings are verbatim (titles, subtitles, buttons)', () => {
    const ar = JSON.parse(read('i18n/messages/ar.json'));
    expect(ar.auth.login).toMatchObject({
      title: 'تسجيل الدخول',
      subtitle: 'ادخل وكمّل شغلك على متجرك.',
      signIn: 'ادخل',
      signingIn: 'بندخّلك…',
      brandTitle: 'متجرك مستنيك.',
      brandSubtitle: 'طلباتك ومنتجاتك وعملاءك في مكان واحد.',
      forgotPassword: 'نسيت كلمة السر؟',
      passkeySignIn: 'ادخل بمفتاح المرور',
      rememberMe: 'افتكر الإيميل بتاعي',
    });
    expect(ar.onboarding.signup).toMatchObject({
      title: 'افتح متجرك',
      subtitle: '14 يوم ببلاش. هتختار طريقة دفع اشتراكك قبل ما تنشر، ومش هتدفع حاجة النهارده.',
      phoneHelp: 'رقم موبايل مصري عشان نقدر نوصلك بخصوص حسابك.',
      submit: 'افتح المتجر',
      submitting: 'بنفتح متجرك…',
      noAccount: 'جديد على ابدأ ستور؟',
      createStore: 'افتح متجرك',
    });
    expect(ar.onboarding.signup.errors.legalRequired).toBe(
      'لازم توافق على الشروط عشان نفتح متجرك.'
    );
    expect(ar.auth.forgot).toMatchObject({
      title: 'استرجاع كلمة السر',
      submit: 'ابعت اللينك',
      backToLogin: 'ارجع لتسجيل الدخول',
    });
    expect(ar.auth.reset).toMatchObject({
      title: 'كلمة سر جديدة',
      mismatch: 'كلمتين السر مش زي بعض.',
      invalidTitle: 'اللينك ده مش شغال',
      requestNew: 'اطلب لينك جديد',
    });
  });
});

/** The cookie bar (`CookieConsentBanner`) lives in apps/web (ebda.app storefront + tenant domains). */
describe('F5: no cookie bar on auth and onboarding routes', () => {
  const webApp = join(SRC, '../../web/src/app');
  it('apps/admin never mounts a cookie bar (so /login /signup /forgot-password /reset-password /onboarding render none)', () => {
    const hits: string[] = [];
    const walkDir = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walkDir(p);
        else if (
          /\.tsx?$/.test(n) &&
          !/\.test\./.test(n) &&
          /CookieConsentBanner|CookieBar|CookiePreferencesModal/.test(readFileSync(p, 'utf8'))
        )
          hits.push(p);
      }
    };
    walkDir(SRC);
    expect(hits).toEqual([]);
  });
  it('apps/web (the only app with the bar) has no top-level route at any of those paths', () => {
    for (const r of ['login', 'signup', 'forgot-password', 'reset-password', 'onboarding']) {
      expect(existsSync(join(webApp, r))).toBe(false);
    }
  });
});

describe('"Need help?" does not open a mail program', () => {
  it('links the help article on sign-in problems, in a new tab, and that article exists', () => {
    const shell = read('components/auth/AuthShell.tsx');
    expect(shell).not.toContain('mailto:');
    expect(shell).toContain('href={signInHelpUrl(locale)}');
    expect(shell).toContain('help.ebda.app/${locale');
    expect(shell).toContain('account-security/');
    expect(existsSync(join(SRC, '../../help/content/en/account-security.mdx'))).toBe(true);
    expect(existsSync(join(SRC, '../../help/content/ar/account-security.mdx'))).toBe(true);
  });
});
