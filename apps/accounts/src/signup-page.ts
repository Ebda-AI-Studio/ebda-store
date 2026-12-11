/**
 * accounts.ebda.app/signup?product=chat: the Ebda Chat sign-up page (Ruling CHAT-SA-1).
 *
 * A thin page over the SAME endpoints the Store sign-up uses: `POST /signup` (creates an UNVERIFIED identity with no
 * store and mails a code), then `POST /otp/verify`. No auth logic lives here; limiters, CSRF and the verification rules
 * are the service's own. Same shell, CSS and CSP as the sign-in page (no inline script, no inline style). After the code
 * is verified the person goes to `/login?product=chat&return=<chat>` and lands in Ebda Chat, never in the Store.
 */
import { BRAND } from '../../../packages/shared/src/brand/index';
import { PAGE_NOT_READY_COPY } from '../../../packages/shared/src/utils/page-not-ready';
import { safeSignInReturn } from '../../admin/src/lib/sign-in-return';
import { authShellHtml, type SignInLang } from './sign-in-page';

export {
  SIGN_IN_CSS as SIGNUP_CSS,
  SIGN_IN_PAGE_HEADERS as SIGNUP_PAGE_HEADERS,
} from './sign-in-page';

/** Ebda Chat's own origin: the only default destination of this page. */
export const CHAT_URL = `https://${BRAND.domains.whatsappApp}/`;

/** The validated Chat destination: an allowlisted absolute https URL, else Ebda Chat itself (never the Store). */
export function signupReturn(raw: string | null | undefined): string {
  return safeSignInReturn(raw) ?? CHAT_URL;
}

const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!
  );

const COPY = {
  ar: {
    title: 'اعمل حساب في ابدأ شات',
    heading: 'اعمل حسابك',
    subtitle: 'هنبعتلك كود على الإيميل عشان نتأكد إنه بتاعك.',
    firstName: 'الاسم الأول',
    lastName: 'الاسم الأخير',
    email: 'الإيميل',
    password: 'كلمة السر',
    rulesLabel: 'شروط كلمة السر',
    ruleLength: '8 حروف أو أكتر',
    ruleCase: 'حرف كبير وحرف صغير',
    ruleNumber: 'رقم',
    ruleSymbol: 'رمز زي ! أو #',
    show: 'اظهر كلمة السر',
    hide: 'اخفي كلمة السر',
    submit: 'ابعتلي الكود',
    codeTitle: 'اكتب الكود اللي وصلك',
    codeSubtitle: 'بعتنا كود من 6 أرقام على إيميلك. اكتبه هنا عشان نفعّل حسابك.',
    code: 'الكود',
    verify: 'فعّل حسابي',
    resend: 'ابعتلي كود جديد',
    resent: 'لو الإيميل ده مسجّل عندنا، هيوصلك كود جديد.',
    back: 'غيّر الإيميل أو البيانات',
    haveAccount: 'عندك حساب؟',
    signIn: 'ادخل',
    noscript: 'الصفحة دي محتاجة JavaScript عشان نعمل حسابك. شغّله وجرّب تاني.',
    switchTo: 'English',
    skip: 'تخطَّ إلى المحتوى',
  },
  en: {
    title: 'Create your Ebda Chat account',
    heading: 'Create your account',
    subtitle: 'We will email you a code to confirm the address is yours.',
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Email',
    password: 'Password',
    rulesLabel: 'Password requirements',
    ruleLength: '8 characters or more',
    ruleCase: 'An upper and a lower case letter',
    ruleNumber: 'A number',
    ruleSymbol: 'A symbol like ! or #',
    show: 'Show password',
    hide: 'Hide password',
    submit: 'Send me the code',
    codeTitle: 'Enter the code we sent you',
    codeSubtitle: 'We emailed a 6-digit code. Enter it here to activate your account.',
    code: 'Code',
    verify: 'Activate my account',
    resend: 'Send me a new code',
    resent: 'If that address is registered with us, a new code is on its way.',
    back: 'Change my email or details',
    haveAccount: 'Have an account?',
    signIn: 'Sign in',
    noscript: 'This page needs JavaScript to create your account. Turn it on and try again.',
    switchTo: 'العربية',
    skip: 'Skip to content',
  },
} as const;

/** Fixed sentences the script shows: the service's own text never reaches the page. */
const MESSAGES = {
  ar: {
    invalidInput: 'راجع البيانات وشروط كلمة السر اللي تحتها، وجرّب تاني.',
    tooManyAttempts: 'محاولات كتير. استنى كام دقيقة وجرّب تاني.',
    invalidCode: 'الكود غلط أو خلص وقته. جرّب تاني.',
    serverError: 'حصلت مشكلة من عندنا. جرّب تاني بعد شوية.',
    sending: 'بنبعت الكود…',
    verifying: 'بنتحقق من الكود…',
    resent: COPY.ar.resent,
    met: 'تمام',
    unmet: 'لسه',
  },
  en: {
    invalidInput: 'Check your details and the password requirements below, then try again.',
    tooManyAttempts: 'Too many attempts. Please wait a few minutes and try again.',
    invalidCode: 'That code is wrong or has expired. Try again.',
    serverError: 'Something went wrong on our side. Try again in a moment.',
    sending: 'Sending the code…',
    verifying: 'Checking the code…',
    resent: COPY.en.resent,
    met: 'Done',
    unmet: 'Not yet',
  },
} as const;

interface SignupPageInput {
  lang: SignInLang;
  /** Already validated by `signupReturn`. */
  returnTo: string;
}

/** The query that carries the person's context to another page. */
function carry(returnTo: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams(extra);
  q.set('product', 'chat');
  if (returnTo !== CHAT_URL) q.set('return', returnTo);
  return `?${q.toString()}`;
}

export function renderSignupPage({ lang, returnTo }: SignupPageInput): string {
  const c = COPY[lang];
  const other: SignInLang = lang === 'ar' ? 'en' : 'ar';
  const msgs = JSON.stringify(MESSAGES[lang]).replace(/</g, '\\u003c');
  // The Chat sign-in page this hands over to, carrying the validated Chat destination.
  const loginUrl = `/login?${new URLSearchParams({ product: 'chat', return: returnTo, lang })}`;
  const eye =
    '<svg class="on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>' +
    '<svg class="off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true" focusable="false"><path d="M3 3l18 18M10.6 5.1A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 4.4-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const rules = (['length', 'case', 'number', 'symbol'] as const)
    .map(
      k =>
        `<li data-rule="${k}">${esc(c[`rule${k[0]!.toUpperCase()}${k.slice(1)}` as 'ruleLength'])}<span class="sr"></span></li>`
    )
    .join('');
  const body = `<section id="step-details">
<h1>${esc(c.heading)}</h1>
<p class="sub">${esc(c.subtitle)}</p>
<noscript><p class="alert">${esc(c.noscript)}</p></noscript>
<p class="late" id="late">${esc(PAGE_NOT_READY_COPY[lang].waiting)}</p>
<p class="alert" id="error" role="alert" tabindex="-1" hidden></p>
<form id="signup-form" method="post" novalidate>
<div class="field"><label for="first-name">${esc(c.firstName)}</label>
<input id="first-name" name="firstName" type="text" autocomplete="given-name" required maxlength="100"></div>
<div class="field"><label for="last-name">${esc(c.lastName)}</label>
<input id="last-name" name="lastName" type="text" autocomplete="family-name" maxlength="100"></div>
<div class="field"><label for="email">${esc(c.email)}</label>
<input id="email" name="email" type="email" autocomplete="username" inputmode="email" dir="ltr" required maxlength="254"></div>
<div class="field"><label for="password">${esc(c.password)}</label>
<div class="pw" id="pw-wrap"><input id="password" name="password" type="password" autocomplete="new-password" dir="ltr" required maxlength="200" aria-describedby="password-rules"><button type="button" id="pw-toggle" aria-label="${esc(c.show)}" data-show="${esc(c.show)}" data-hide="${esc(c.hide)}">${eye}</button></div>
<ul class="rules" id="password-rules" aria-live="polite" aria-label="${esc(c.rulesLabel)}">${rules}</ul></div>
<div class="hp" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off" aria-hidden="true"></div>
<button type="submit" data-label="${esc(c.submit)}">${esc(c.submit)}</button>
</form>
<p class="switch">${esc(c.haveAccount)} <a href="${esc(loginUrl)}">${esc(c.signIn)}</a></p>
</section>
<section id="step-code" hidden>
<h1>${esc(c.codeTitle)}</h1>
<p class="sub">${esc(c.codeSubtitle)}</p>
<p class="alert" id="code-error" role="alert" tabindex="-1" hidden></p>
<p class="hint" id="code-note" role="status" hidden></p>
<form id="code-form" method="post" novalidate>
<div class="field"><label for="code">${esc(c.code)}</label>
<input id="code" name="code" type="text" autocomplete="one-time-code" inputmode="numeric" dir="ltr" required maxlength="6"></div>
<button type="submit" data-label="${esc(c.verify)}">${esc(c.verify)}</button>
</form>
<p class="switch"><button type="button" class="link" id="resend">${esc(c.resend)}</button></p>
<p class="switch"><button type="button" class="link" id="back">${esc(c.back)}</button></p>
</section>
<script type="application/json" id="messages">${msgs}</script>`;
  return authShellHtml({
    lang,
    product: 'chat',
    docTitle: c.title,
    scripts: '<script src="/signup.js" defer></script>',
    langHref: `/signup${carry(returnTo, { lang: other })}`,
    skip: c.skip,
    switchTo: c.switchTo,
    mainAttrs: `data-return="${esc(returnTo)}" data-login="${esc(loginUrl)}" data-lang="${lang}"`,
    body,
  });
}

/** Plain script (no build step), served as /signup.js. */
export const SIGNUP_JS = `(function () {
  'use strict';
  var main = document.getElementById('main');
  if (!main) return;
  var msgs = JSON.parse(document.getElementById('messages').textContent || '{}');
  var loginUrl = main.getAttribute('data-login') || '/login?product=chat';
  var lang = main.getAttribute('data-lang') === 'en' ? 'en' : 'ar';
  var $ = function (id) { return document.getElementById(id); };
  $('late').hidden = true;
  var email = '';
  var password = '';

  function keyFor(status, code) {
    if (status === 429 || code === 'TOO_MANY_ATTEMPTS') return 'tooManyAttempts';
    if (code === 'INVALID_CODE') return 'invalidCode';
    if (status === 400) return 'invalidInput';
    return 'serverError';
  }
  function say(box, key) {
    box.textContent = msgs[key] || msgs.serverError;
    box.hidden = false;
    box.focus();
  }
  function busy(form, on, label) {
    var b = form.querySelector('button[type=submit]');
    b.disabled = on;
    b.textContent = on ? msgs[label] : b.getAttribute('data-label');
  }
  // pq-allow(duplicate-helper): twin of apps/accounts/src/sign-in-page.ts (a served script cannot share code with another page's script)
  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().then(function (j) { return { r: r, j: j }; }, function () { return { r: r, j: null }; });
    });
  }
  function refusal(res) {
    return keyFor(res.r.status, res.j && res.j.error ? res.j.error.code : undefined);
  }
  function showStep(code) {
    $('step-details').hidden = code;
    $('step-code').hidden = !code;
    $(code ? 'code' : 'first-name').focus();
  }

  // Live password rules (display only: the server's policy is unchanged) and the show / hide button.
  var rules = document.querySelectorAll('#password-rules li');
  function paintRules(submitted) {
    var p = $('password').value;
    var ok = {
      length: p.length >= 8,
      case: /[A-Z]/.test(p) && /[a-z]/.test(p),
      number: /[0-9]/.test(p),
      symbol: /[^A-Za-z0-9]/.test(p)
    };
    Array.prototype.forEach.call(rules, function (li) {
      var met = ok[li.getAttribute('data-rule')];
      li.className = met ? 'met' : submitted ? 'bad' : '';
      li.querySelector('.sr').textContent = ' ' + (met ? msgs.met : msgs.unmet);
    });
  }
  paintRules(false);
  $('password').addEventListener('input', function () { paintRules(false); });
  $('pw-toggle').addEventListener('click', function () {
    var wrap = $('pw-wrap');
    var shown = !wrap.hasAttribute('data-shown');
    if (shown) wrap.setAttribute('data-shown', ''); else wrap.removeAttribute('data-shown');
    $('password').type = shown ? 'text' : 'password';
    this.setAttribute('aria-label', this.getAttribute(shown ? 'data-hide' : 'data-show'));
  });

  $('signup-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var err = $('error');
    var first = $('first-name').value.trim();
    email = $('email').value.trim();
    password = $('password').value;
    if (!first || !email || !password) return;
    err.hidden = true;
    $('password').removeAttribute('aria-invalid');
    busy(form, true, 'sending');
    post('/signup', {
      email: email,
      password: password,
      firstName: first,
      lastName: $('last-name').value.trim(),
      language: lang,
      website: $('website').value
    }).then(function (res) {
      if (!res.r.ok) {
        if (refusal(res) === 'invalidInput') { paintRules(true); $('password').setAttribute('aria-invalid', 'true'); }
        return say(err, refusal(res));
      }
      $('code-error').hidden = true;
      $('code-note').hidden = true;
      showStep(true);
    }, function () { say(err, 'serverError'); }).then(function () { busy(form, false); });
  });

  $('code-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var err = $('code-error');
    var code = $('code').value.trim();
    if (!/^\\d{6}$/.test(code)) return say(err, 'invalidCode');
    err.hidden = true;
    busy(form, true, 'verifying');
    post('/otp/verify', { email: email, code: code, password: password }).then(function (res) {
      if (!res.r.ok || !res.j || !res.j.success) return say(err, refusal(res));
      // Verified: sign in on the Chat-branded sign-in page, which returns the person to Ebda Chat.
      password = '';
      window.location.assign(loginUrl);
    }, function () { say(err, 'serverError'); }).then(function () { busy(form, false); });
  });

  $('resend').addEventListener('click', function () {
    var err = $('code-error');
    err.hidden = true;
    post('/otp/resend', { email: email }).then(function (res) {
      if (!res.r.ok) return say(err, refusal(res));
      var n = $('code-note');
      n.textContent = msgs.resent;
      n.hidden = false;
    }, function () { say(err, 'serverError'); });
  });
  $('back').addEventListener('click', function () {
    $('error').hidden = true;
    showStep(false);
  });
})();
`;
