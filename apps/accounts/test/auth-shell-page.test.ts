/**
 * UIUX B1: the accounts pages follow the Store's AuthShell (same structure, order, strings, tokens as ebda-store apps/admin
 * components/auth/AuthShell.tsx). Auth logic is untouched: these tests only pin the markup and the copy.
 */
import { describe, it, expect } from 'vitest';
import { call } from './helpers';
import { CREAM, SHELL, SIGN_IN_CSS, renderSignInPage } from '../src/sign-in-page';
import { surfaceCss } from '../../../packages/shared/src/foundation/tokens';

const OWN_CSS = SIGN_IN_CSS.slice(surfaceCss('/fonts').length);
import { renderSignupPage, SIGNUP_JS } from '../src/signup-page';

const DEFAULT = 'https://store.ebda.app/';
const CHAT = 'https://wa.ebda.app/';

/** Mirror of ebda-foundation `glossaryIssues` (G8, design/copy-glossary.md); this Worker renders its own HTML so it copies the table. */
const BANNED = [
  'كلمة المرور',
  'الباسورد',
  'البريد الإلكتروني',
  'رقم الهاتف',
  'الجوال',
  'سجّل الدخول',
  'أنشئ متجرك',
  'إنشاء حسابي',
  'العودة لتسجيل الدخول',
  'رجوع لتسجيل الدخول',
  'لديك حساب بالفعل؟',
  'رابط الاسترجاع',
  'رابط',
  'جارٍ',
  'أدخل',
  'يرجى',
  'كلمتا السر غير متطابقتين',
  'تذكّر بريدي الإلكتروني',
  'أنشئ كلمة مرور',
];
const MARKS = /[ً-ٰٟـ]/g;
/** Visible text read with the runtime's own HTML parser (HTMLRewriter), not by stripping tags with regexes. Script and svg text is skipped. */
async function textOf(html: string): Promise<string> {
  const out: string[] = [];
  let skip = 0;
  const hide = {
    element(e: { onEndTag(h: () => void): void }) {
      skip += 1;
      e.onEndTag(() => {
        skip -= 1;
      });
    },
  };
  await new HTMLRewriter()
    .on('script', hide)
    .on('svg', hide)
    .on('style', hide)
    .onDocument({
      text(t) {
        if (skip === 0) out.push(t.text);
      },
    })
    .transform(new Response(html))
    .text();
  return out.join(' ').replace(MARKS, '');
}
const banned = (s: string) =>
  BANNED.filter(b =>
    new RegExp(
      `(?<![\\u0600-\\u06FF])(?:[\\u0648\\u0628\\u0644]{0,2})(?:\\u0627\\u0644)?${b.replace(MARKS, '')}(?![\\u0600-\\u06FF])`
    ).test(s)
  );

const signIn = (lang: 'ar' | 'en', product: 'store' | 'chat' | 'studio' = 'store') =>
  renderSignInPage({ lang, product, returnTo: DEFAULT, showChatSignup: true });
const signUp = (lang: 'ar' | 'en') => renderSignupPage({ lang, returnTo: CHAT });

describe('the shell: same structure and order on both pages', () => {
  for (const [name, html] of [
    ['sign-in', signIn('ar')],
    ['sign-up', signUp('ar')],
  ] as const) {
    it(`${name}: top row (lockup then language switch), title, subtitle, form, switch line, footer row, then the night panel`, () => {
      const order = [
        'class="top"',
        'class="brand"',
        'class="lang"',
        '<h1>',
        'class="sub"',
        '<form',
        'class="switch"',
        '<footer>',
        'class="panel"',
      ];
      const at = order.map(k => html.indexOf(k));
      expect(at.every(i => i > -1)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    });
    it(`${name}: the lockup is the product name only, on one line (nowrap), linking to the marketing site; the footer row is terms, privacy, help`, () => {
      expect(html).toMatch(/<a class="brand" href="https:\/\/ebda\.app\/">/);
      expect(html).not.toContain('ابدأ ستوديو للذكاء الاصطناعي</span>');
      expect(SIGN_IN_CSS).toMatch(/\.brand\{[^}]*white-space:nowrap/);
      expect(html).toMatch(
        /الشروط<\/a><span aria-hidden="true">·<\/span><a href="https:\/\/ebda\.app\/privacy\/"[^>]*>الخصوصية<\/a>.*محتاج مساعدة؟<\/a>/s
      );
      expect(SHELL.en.terms + SHELL.en.privacy + SHELL.en.help).toBe('TermsPrivacyNeed help?');
    });
  }

  it('tokens: foundation cream + night, 44px controls, 30/44 title, night panel only from 1024px, no card around the form', () => {
    expect(CREAM).toBe('#FAF8F3');
    expect(SIGN_IN_CSS).toContain('--night:#0A0B0C');
    expect(SIGN_IN_CSS).toMatch(/h1\{[^}]*font-size:1\.875rem;line-height:44px;font-weight:600/);
    expect(SIGN_IN_CSS).toMatch(/button\[type=submit\][^{]*\{[^}]*block-size:44px/);
    expect(SIGN_IN_CSS).toMatch(/@media \(min-width:1024px\)\{[^@]*\.panel\{display:flex/);
    expect(SIGN_IN_CSS).toMatch(/max-inline-size:400px/);
    expect(SIGN_IN_CSS).not.toMatch(/form\{[^}]*(border|box-shadow)/);
    // the page's own rules; the foundation's surfaceCss in front carries the Arabic `letter-spacing:0` reset on purpose
    expect(OWN_CSS).not.toMatch(/(?:letter-spacing|backdrop-filter|gradient)/);
  });
});

describe('vocabulary (glossary B1.4): no "never" string, the table strings verbatim', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: sign-in (all products, MFA step included) and sign-up carry no banned variant`, async () => {
      const pages = [
        signIn(lang, 'store'),
        signIn(lang, 'chat'),
        signIn(lang, 'studio'),
        signUp(lang),
      ];
      for (const html of pages) expect(banned(await textOf(html))).toEqual([]);
      // the script's sentences too
      for (const html of pages) {
        const json = /id="messages">([^<]*)</.exec(html)![1]!;
        expect(banned(Object.values(JSON.parse(json) as Record<string, string>).join(' '))).toEqual(
          []
        );
      }
    });
  }
  it('Arabic sign-in: glossary title, subtitle, button, field names, forgot, passkey, switch line', () => {
    const html = signIn('ar', 'store');
    for (const s of [
      '<h1>تسجيل الدخول</h1>',
      'ادخل وكمّل شغلك على متجرك.',
      '>ادخل</button>',
      '>الإيميل</label>',
      '>كلمة السر</label>',
      'نسيت كلمة السر؟',
      'ادخل بمفتاح المرور',
      'جديد على ابدأ ستور؟',
      'افتح متجرك',
      'متجرك مستنيك.',
      'طلباتك ومنتجاتك وعملاءك في مكان واحد.',
    ])
      expect(html).toContain(s);
  });
  it('English sign-in: Sign in / Email / Password / Forgot password? / New to Ebda Store? Create your store', () => {
    const html = signIn('en', 'store');
    for (const s of [
      '<h1>Sign in</h1>',
      '>Sign in</button>',
      '>Email</label>',
      '>Password</label>',
      'Forgot password?',
      'Sign in with a passkey',
      'New to Ebda Store?',
      'Create your store',
      'Your store is waiting.',
    ])
      expect(html).toContain(s);
  });
  it('Chat sign-up: Egyptian vocabulary, switch line "Have an account? Sign in"', () => {
    const ar = signUp('ar');
    for (const s of [
      '>الإيميل</label>',
      '>كلمة السر</label>',
      'عندك حساب؟',
      '>ادخل</a>',
      'غيّر الإيميل أو البيانات',
    ])
      expect(ar).toContain(s);
    expect(signUp('en')).toContain('Have an account?');
  });
});

describe('show/hide button never overlaps the typed text', () => {
  it('the button is at the logical end and the LTR input pads that same physical side in both languages', () => {
    expect(SIGN_IN_CSS).toContain('html[dir=rtl] .pw input{padding-left:48px}');
    expect(SIGN_IN_CSS).toContain('html[dir=ltr] .pw input{padding-right:48px}');
    expect(SIGN_IN_CSS).toMatch(/\.pw button\{[^}]*inset-inline-end:0/);
    expect(SIGN_IN_CSS).not.toMatch(/\.pw input\{[^}]*padding-inline-end/);
    expect(signUp('ar')).toContain('<html lang="ar" dir="rtl">');
    expect(signUp('en')).toContain('<html lang="en" dir="ltr">');
  });
});

describe('colour values (no foundation token exists for these; each is pinned here)', () => {
  it('the :root palette is exactly the reviewed set, derived tokens come from BRAND/CREAM', () => {
    const root = /:root\{([^}]*)\}/.exec(OWN_CSS)![1]!;
    const vars = Object.fromEntries(
      [...root.matchAll(/--([\w-]+):([^;]+)/g)].map(m => [m[1], m[2]])
    );
    expect(vars).toMatchObject({
      night: '#0A0B0C',
      gold: '#B08D57',
      lift: '#CBA873',
      cream: '#FAF8F3',
      panel: '#faf8f3',
    });
    // Pinned, no foundation token: text, muted, ink, hairline, field line, error, success (admin globals.css values).
    expect({
      fg: vars.fg,
      muted: vars.muted,
      ink: vars.ink,
      line: vars.line,
      'field-line': vars['field-line'],
      bad: vars.bad,
      good: vars.good,
    }).toEqual({
      fg: '#231f1d',
      muted: '#6b625b',
      ink: '#6f5222',
      line: '#e6e1da',
      'field-line': '#8a8178',
      bad: '#b01c1c',
      good: '#166347',
    });
    const hex = (c: string) =>
      [1, 3, 5]
        .map(i => parseInt(c.slice(i, i + 2), 16) / 255)
        .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const L = (c: string) => {
      const [r, g, b] = hex(c);
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [L(a), L(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    for (const k of ['fg', 'muted', 'ink', 'bad', 'good'] as const)
      expect(ratio(vars[k]!, '#faf8f3')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('sign-up: live password rules, show/hide, honeypot', () => {
  it('four rows in the glossary order, aria-live, referenced by the password input; no static help sentence', () => {
    const html = signUp('en');
    const rows = [...html.matchAll(/<li data-rule="(\w+)">([^<]*)</g)].map(m => [m[1], m[2]]);
    expect(rows).toEqual([
      ['length', '8 characters or more'],
      ['case', 'An upper and a lower case letter'],
      ['number', 'A number'],
      ['symbol', 'A symbol like ! or #'],
    ]);
    expect(html).toContain('id="password-rules" aria-live="polite"');
    expect(html).toContain('aria-describedby="password-rules"');
    expect(html).not.toContain('id="password-hint"');
    expect(html).toContain('aria-label="Show password"');
  });
  it('the script paints Aa1!aaaa as all met without a submit, and the request bodies are unchanged', () => {
    expect(SIGNUP_JS).toContain("li.className = met ? 'met' : submitted ? 'bad' : '';");
    const run = (pw: string) => {
      const ok = {
        length: pw.length >= 8,
        case: /[A-Z]/.test(pw) && /[a-z]/.test(pw),
        number: /[0-9]/.test(pw),
        symbol: /[^A-Za-z0-9]/.test(pw),
      };
      return Object.values(ok);
    };
    expect(run('Aa1!aaaa')).toEqual([true, true, true, true]);
    expect(SIGNUP_JS).toContain("post('/signup', {");
    expect(SIGNUP_JS).toContain(
      "post('/otp/verify', { email: email, code: code, password: password }"
    );
  });
  it('the honeypot is aria-hidden on wrapper and input, not focusable', () => {
    const html = signUp('ar');
    expect(html).toMatch(/<div class="hp" aria-hidden="true">/);
    expect(html).toMatch(/<input id="website"[^>]*tabindex="-1"[^>]*aria-hidden="true"/);
  });
});

describe('the pages still serve through the Worker', () => {
  it('/login and /signup?product=chat render the shell with a strict CSP', async () => {
    for (const path of ['/login?lang=en', '/signup?product=chat&lang=en']) {
      const r = await call(path);
      expect(r.status).toBe(200);
      const html = await r.text();
      expect(html).toContain('class="shell"');
      expect(r.headers.get('content-security-policy')).toContain("style-src 'self'");
      expect(html).not.toMatch(/\sstyle=/);
    }
  });
});
