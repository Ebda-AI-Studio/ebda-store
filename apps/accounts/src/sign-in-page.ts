/**
 * accounts.ebda.app/login: the Ebda AI Studio sign-in page (Ruling ACCOUNTS-PAGE-1).
 *
 * A thin page over the SAME endpoints the Store sign-in (store.ebda.app/login) calls: `POST /login` with
 * `{ email, password, aud: 'store' }`, then `POST /login/mfa` when a code is required. No auth logic lives here; the
 * limiters, CSRF and cookie are the service's own. The page's script and CSS are served by this Worker so the CSP
 * allows no inline script and no inline style.
 *
 * `return` (Ebda Chat's existing parameter) or `return_to` is validated HERE, server-side, by the Store's own
 * allowlist function (Ruling SIGNIN-RETURN-1, imported, not copied), and only the validated URL reaches the page.
 */
import { BRAND, brandMarkSvg } from '../../../packages/shared/src/brand/index';
import { surfaceCss } from '../../../packages/shared/src/foundation/tokens';
import { legalPolicyUrl } from '../../../packages/shared/src/legal/index';
import { PAGE_NOT_READY_COPY } from '../../../packages/shared/src/utils/page-not-ready';
import { safeSignInReturn } from '../../admin/src/lib/sign-in-return';

export type SignInLang = 'ar' | 'en';
/** Which product the person is opening. `studio` = none or unknown: the generic Ebda AI Studio sign-in. */
export type SignInProduct = 'store' | 'chat' | 'studio';

/**
 * `?product=` is an allowlist of product ids; the raw value is never rendered. Ebda Chat may name itself `chat` or by
 * its audience id `whatsapp`; the Store as `store`. Anything else is the generic studio sign-in.
 */
export function signInProduct(raw: string | null | undefined): SignInProduct {
  if (raw === 'chat' || raw === 'whatsapp') return 'chat';
  if (raw === 'store') return 'store';
  return 'studio';
}

/** Where a person goes after signing in when no allowlisted `return` came with them. */
export const DEFAULT_RETURN = `https://${BRAND.domains.storeApp}/`;
const STORE = `https://${BRAND.domains.storeApp}`;

/** The validated destination: an allowlisted absolute https URL, else the Store. */
export function signInReturn(raw: string | null | undefined): string {
  return safeSignInReturn(raw) ?? DEFAULT_RETURN;
}

/** ebda-foundation `--ebda-cream` (tokens.css); BRAND.colors has no cream. */
// pq-allow(unused-export): pinned against the foundation token in test/auth-shell-page.test.ts
export const CREAM = '#FAF8F3';

const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!
  );

const COPY = {
  ar: {
    // The title is the same on every page of the family (glossary B1.4); the product is named by the lockup.
    docTitle: {
      studio: 'تسجيل الدخول',
      store: 'تسجيل الدخول إلى ابدأ ستور',
      chat: 'تسجيل الدخول إلى ابدأ شات',
    },
    title: 'تسجيل الدخول',
    subtitle: {
      studio: 'حساب واحد بيدخلك على كل منتجات ابدأ ستوديو للذكاء الاصطناعي.',
      store: 'ادخل وكمّل شغلك على متجرك.',
      chat: 'ادخل وكمّل على ابدأ شات.',
    },
    email: 'الإيميل',
    password: 'كلمة السر',
    signIn: 'ادخل',
    forgot: 'نسيت كلمة السر؟',
    passkey: 'ادخل بمفتاح المرور',
    noAccount: 'جديد على ابدأ ستور؟',
    createStore: 'افتح متجرك',
    chatNoAccount: 'معاك دعوة؟',
    chatCreate: 'اعمل حسابك',
    mfaTitle: 'اكتب كود التحقق',
    mfaSubtitle: 'اكتب الكود اللي فيه 6 أرقام من تطبيق المصادقة.',
    mfaBackupSubtitle: 'اكتب واحد من أكواد الاحتياط اللي حفظتها.',
    mfaCode: 'كود التحقق',
    mfaVerify: 'تحقّق',
    mfaBackupLink: 'استخدم كود احتياطي بدل كده',
    mfaTotpLink: 'استخدم تطبيق المصادقة بدل كده',
    back: 'ارجع لتسجيل الدخول',
    lostLink: 'ضاع منك الجهاز؟',
    recTitle: 'ضاع منك جهاز التحقق؟',
    recIntro:
      'هنبعتلك كود على إيميلك. بعد ما تأكده، بنستنى 24 ساعة قبل ما نقفل التحقق بخطوتين، وبنبلّغك على الإيميل في كل خطوة.',
    recSend: 'ابعتلي الكود',
    recCodeTitle: 'اكتب الكود اللي وصلك',
    recCodeIntro: 'لو الإيميل ده ليه حساب بيحتاج الخطوة دي، الكود وصله. بيفضل شغّال 30 دقيقة.',
    recConfirm: 'أكّد الطلب',
    recWaitTitle: 'طلبك اتسجّل',
    recWaitAt: 'تقدر تكمّل بعد',
    recWaitIntro:
      'ارجع هنا بعد الميعاد ده، واكتب نفس الكود. بعتنالك كمان زرار على الإيميل لو عايز تلغي الطلب.',
    recFinish: 'اقفل التحقق بخطوتين',
    recCancel: 'ألغي الطلب',
    recLinkTitle: 'تلغي الطلب؟',
    recLinkIntro: 'التحقق بخطوتين هيفضل شغّال.',
    recDeadTitle: 'اللينك ده مبقاش شغّال.',
    recCodeLabel: 'الكود',
    recDoneTitle: 'اتقفل التحقق بخطوتين',
    recDoneIntro: 'ادخل بالإيميل وكلمة السر، وشغّله من جديد من إعدادات الأمان.',
    recCancelledTitle: 'اتلغى الطلب',
    recCancelledIntro: 'حسابك زي ما هو. التحقق بخطوتين لسه شغّال.',
    recPasskeys:
      'كل مفاتيح المرور على الحساب هتتمسح، حتى اللي على أجهزة لسه معاك، لأننا مش بنقدر نعرف أنهي جهاز هو اللي ضاع.',
    recDonePasskeys:
      'وأي مفاتيح مرور على الحساب اتمسحت كمان. ضيفها من جديد من إعدادات الأمان على الأجهزة اللي معاك.',
    // shown in place of the authenticator-app sentences when the account has only a passkey
    pkRecIntro:
      'هنبعتلك كود على إيميلك. بعد ما تأكده، بنستنى 24 ساعة قبل ما نمسح مفاتيح المرور، وبنبلّغك على الإيميل في كل خطوة.',
    pkRecTitle: 'ضاع منك الجهاز؟',
    pkRecWaitIntro:
      'ارجع هنا خلال 24 ساعة بعد الميعاد ده، واكتب نفس الكود. لو اتأخرت هتبدأ الطلب من الأول. ولو عايز تلغيه، دوس على الزرار اللي بعتناه على الإيميل.',
    pkRecFinish: 'امسح مفاتيح المرور',
    pkDoneTitle: 'مفاتيح المرور اتمسحت',
    pkDoneIntro:
      'ادخل بالإيميل وكلمة السر، وضيف مفاتيح المرور من جديد من إعدادات الأمان على الأجهزة اللي معاك.',
    pkLinkIntro: 'مفاتيح المرور هتفضل زي ما هي.',
    pkCancelledIntro: 'حسابك زي ما هو. مفاتيح المرور لسه موجودة.',
    noscript: 'الصفحة دي محتاجة JavaScript عشان تدخل. شغّله وجرّب تاني.',
    switchTo: 'English',
    skip: 'تخطَّ إلى المحتوى',
  },
  en: {
    docTitle: {
      studio: 'Sign in',
      store: 'Sign in to Ebda Store',
      chat: 'Sign in to Ebda Chat',
    },
    title: 'Sign in',
    subtitle: {
      studio: 'One account for every Ebda AI Studio product.',
      store: 'Sign in and get back to your store.',
      chat: 'Sign in and carry on in Ebda Chat.',
    },
    email: 'Email',
    password: 'Password',
    signIn: 'Sign in',
    forgot: 'Forgot password?',
    passkey: 'Sign in with a passkey',
    noAccount: 'New to Ebda Store?',
    createStore: 'Create your store',
    chatNoAccount: 'Have an invitation?',
    chatCreate: 'Create your account',
    mfaTitle: 'Enter your verification code',
    mfaSubtitle: 'Enter the 6-digit code from your authenticator app.',
    mfaBackupSubtitle: 'Enter one of the backup codes you saved.',
    mfaCode: 'Verification code',
    mfaVerify: 'Verify',
    mfaBackupLink: 'Use a backup code instead',
    mfaTotpLink: 'Use your authenticator app instead',
    back: 'Back to sign in',
    lostLink: 'Lost your device?',
    recTitle: 'Lost your verification device?',
    recIntro:
      'We will email you a code. Once you confirm it, we wait 24 hours before turning off two-step sign-in, and we email you at every step.',
    recSend: 'Email me a code',
    recCodeTitle: 'Enter the code we sent',
    recCodeIntro:
      'If this email has an account that needs this step, the code is on its way. It works for 30 minutes.',
    recConfirm: 'Confirm the request',
    recWaitTitle: 'Your request is in',
    recWaitAt: 'You can finish after',
    recWaitIntro:
      'Come back after that time and enter the same code. We also emailed you a button in case you want to cancel the request.',
    recFinish: 'Turn off two-step sign-in',
    recCancel: 'Cancel the request',
    recLinkTitle: 'Cancel the request?',
    recLinkIntro: 'Two-step sign-in stays on.',
    recDeadTitle: 'This link no longer works.',
    recCodeLabel: 'Code',
    recDoneTitle: 'Two-step sign-in is off',
    recDoneIntro:
      'Sign in with your email and password, then turn it on again in security settings.',
    recCancelledTitle: 'Request cancelled',
    recCancelledIntro: 'Your account is unchanged. Two-step sign-in is still on.',
    recPasskeys:
      'All passkeys on the account will be removed, including those on devices you still have, because we cannot know which device was lost.',
    recDonePasskeys:
      'Any passkeys on the account were removed too. Add them again in security settings on the devices you have.',
    pkRecIntro:
      'We will email you a code. Once you confirm it, we wait 24 hours before removing your passkeys, and we email you at every step.',
    pkRecTitle: 'Lost your device?',
    pkRecWaitIntro:
      'Come back within 24 hours after that time and enter the same code. If you miss it, you start again. To cancel, press the button in the email we sent you.',
    pkRecFinish: 'Remove the passkeys',
    pkDoneTitle: 'Your passkeys were removed',
    pkDoneIntro:
      'Sign in with your email and password, then add your passkeys again in security settings on the devices you have.',
    pkLinkIntro: 'Your passkeys stay as they are.',
    pkCancelledIntro: 'Your account is unchanged. Your passkeys are still there.',
    noscript: 'This page needs JavaScript to sign you in. Turn it on and try again.',
    switchTo: 'العربية',
    skip: 'Skip to content',
  },
} as const;

/**
 * The fixed sentences the script shows. Keys and wording follow the Store sign-in (`signInMessageKey` in
 * apps/admin/src/lib/sign-in-error.ts and the `auth.login` messages): the service's own text never reaches the page.
 */
const MESSAGES = {
  ar: {
    invalidCredentials: 'الإيميل أو كلمة السر مش مظبوطين. راجعهم وجرّب تاني.',
    emailNotVerified: 'لازم تأكد الإيميل بتاعك الأول. بعتنالك كود.',
    tooManyAttempts: 'محاولات كتير. استنى كام دقيقة وجرّب تاني.',
    invalidCode: 'الكود غلط أو خلص وقته. جرّب تاني.',
    serverError: 'حصلت مشكلة من عندنا. جرّب تاني بعد شوية.',
    loginFailed: 'معرفناش ندخّلك. جرّب تاني.',
    mfaVerifyFailed: 'معرفناش نتحقق من الكود. جرّب تاني.',
    adminNeedsSecondFactor:
      'مسؤولو المنصة بيدخلوا بمفتاح مرور أو كود من تطبيق المصادقة. استخدم مفتاح المرور عشان تكمّل.',
    passkeyNeeded:
      'الحساب ده عليه مفتاح مرور، فكلمة السر لوحدها مش كفاية. استخدم «ادخل بمفتاح المرور».',
    recWaiting: 'لسه بدري. تقدر تكمّل بعد',
    recNeedsPassword:
      'عشان تقفل التحقق بخطوتين بالطريقة دي، ادخل بكلمة السر مش بالكود اللي على الإيميل.',
    recNeedsPasswordFrom:
      'ادخل بكلمة السر مش بالكود اللي على الإيميل. ولسه مش قادرين نتأكد إن كلمة السر بقالها مدة كفاية من غير تغيير. أقرب معاد تقدر تبدأ فيه:',
    recPasswordNew:
      'لسه مش قادرين نتأكد إن كلمة السر بقالها مدة كفاية من غير تغيير. أقرب معاد تقدر تبدأ فيه:',
    recSending: 'بنبعت الكود…',
    signInAgain: 'وقت تسجيل الدخول خلص. من فضلك سجّل دخولك تاني.',
    signingIn: 'بندخّلك…',
    verifying: 'بنتحقق من الكود…',
  },
  en: {
    invalidCredentials: 'The email or password is not right. Check them and try again.',
    emailNotVerified: 'Please verify your email first. We sent you a code.',
    tooManyAttempts: 'Too many attempts. Please wait a few minutes and try again.',
    invalidCode: 'That code is wrong or has expired. Try again.',
    serverError: 'Something went wrong on our side. Try again in a moment.',
    loginFailed: 'We could not sign you in. Try again.',
    mfaVerifyFailed: 'We could not verify the code. Try again.',
    adminNeedsSecondFactor:
      'Platform admins sign in with a passkey or an authenticator code. Use your passkey to continue.',
    passkeyNeeded:
      'This account has a passkey, so the password alone does not sign in. Use “Sign in with a passkey”.',
    recWaiting: 'Too early. You can finish after',
    recNeedsPassword:
      'To turn off two-step sign-in this way, sign in with your password, not an emailed code.',
    recNeedsPasswordFrom:
      'Sign in with your password, not an emailed code. We also cannot yet confirm that your password has been unchanged for long enough. The earliest you can start is',
    recPasswordNew:
      'We cannot yet confirm that your password has been unchanged for long enough. The earliest you can start is',
    recSending: 'Sending the code…',
    signInAgain: 'Your sign-in has expired. Please sign in again.',
    signingIn: 'Signing you in…',
    verifying: 'Checking the code…',
  },
} as const;

export interface SignInPageInput {
  lang: SignInLang;
  /** Show the Chat sign-up link (the flag lives in Chat; accounts learns it from `CHAT_SIGNUP_OPEN`). Default hidden. */
  showChatSignup?: boolean;
  product: SignInProduct;
  /** Already validated by `signInReturn`. */
  returnTo: string;
}

/** The query that carries the person's context to another page (language switch, the Store's passkey sign-in). */
function carry(
  product: SignInProduct,
  returnTo: string,
  extra: Record<string, string> = {}
): string {
  const q = new URLSearchParams(extra);
  if (product !== 'studio') q.set('product', product);
  if (returnTo !== DEFAULT_RETURN) q.set('return', returnTo);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The sign-up switch line under the form: Store -> Store sign-up; Chat -> accounts' Chat sign-up, only when the flag allows. */
function switchLineHtml(
  c: (typeof COPY)[SignInLang],
  product: SignInProduct,
  returnTo: string,
  showChatSignup: boolean
): string {
  if (product !== 'chat')
    return `<p class="switch">${esc(c.noAccount)} <a href="${STORE}/signup">${esc(c.createStore)}</a></p>`;
  if (!showChatSignup) return '';
  const q = new URLSearchParams({ product: 'chat' });
  if (returnTo !== DEFAULT_RETURN) q.set('return', returnTo);
  return `<p class="switch">${esc(c.chatNoAccount)} <a href="${esc(`/signup?${q}`)}">${esc(c.chatCreate)}</a></p>`;
}

/**
 * The shared auth shell (UIUX F3 / brief B1.1, the same structure and order as the Store's `AuthShell`): the form column (top
 * row = lockup + language switch, then the page body, then the footer row) and, from 1024px, the night panel beside it.
 * Both accounts pages render through this so they can never drift apart.
 */
export const SHELL = {
  ar: {
    legal: 'الوثائق القانونية',
    terms: 'الشروط',
    privacy: 'الخصوصية',
    help: 'محتاج مساعدة؟',
    panel: {
      store: ['متجرك مستنيك.', 'طلباتك ومنتجاتك وعملاءك في مكان واحد.'],
      chat: ['ابدأ شات', 'ردّ على عملائك على واتساب من مكان واحد، وكل المحادثات مع فريقك.'],
    },
  },
  en: {
    legal: 'Legal',
    terms: 'Terms',
    privacy: 'Privacy',
    help: 'Need help?',
    panel: {
      store: ['Your store is waiting.', 'Orders, products and customers in one place.'],
      chat: [
        'Ebda Chat',
        'Reply to your customers on WhatsApp from one place, with your whole team.',
      ],
    },
  },
} as const;

/** "Need help?" opens the help article on sign-in problems, like the sign-up page, so someone locked out of their email still reaches us. */
function signInHelpUrl(lang: SignInLang): string {
  return `https://help.ebda.app/${lang === 'en' ? 'en/' : ''}account-security/`;
}

export function authShellHtml(i: {
  lang: SignInLang;
  /** Which product's lockup and panel lines; `studio` shows the Store (the sign-in goes to the Store). */
  product: SignInProduct;
  docTitle: string;
  scripts: string;
  langHref: string;
  skip: string;
  switchTo: string;
  mainAttrs: string;
  body: string;
}): string {
  const sh = SHELL[i.lang];
  const other: SignInLang = i.lang === 'ar' ? 'en' : 'ar';
  const p = i.product === 'chat' ? BRAND.productWhatsapp : BRAND.product;
  const productName = i.lang === 'ar' ? p.nameAr : p.nameEn;
  const company = i.lang === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn;
  const [panelTitle, panelBody] = SHELL[i.lang].panel[i.product === 'chat' ? 'chat' : 'store'];
  return `<!doctype html>
<html lang="${i.lang}" dir="${i.lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`${i.docTitle} · ${company}`)}</title>
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="${BRAND.colors.night}">
<link rel="icon" href="https://${BRAND.domains.marketing}/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/sign-in.css">
${i.scripts}
</head>
<body>
<a class="skip" href="#main">${esc(i.skip)}</a>
<div class="shell">
<div class="col">
<div class="inner">
<header class="top"><a class="brand" href="https://${BRAND.domains.marketing}/">${brandMarkSvg({ size: 28 })}<span>${esc(productName)}</span></a><a class="lang" href="${esc(i.langHref)}" hreflang="${other}" lang="${other}">${GLOBE_SVG}${esc(i.switchTo)}</a></header>
<main id="main" ${i.mainAttrs}>
${i.body}
</main>
<footer><nav class="legal" aria-label="${esc(sh.legal)}"><a href="${legalPolicyUrl('terms', i.lang)}" target="_blank" rel="noopener noreferrer">${esc(sh.terms)}</a><span aria-hidden="true">·</span><a href="${legalPolicyUrl('privacy', i.lang)}" target="_blank" rel="noopener noreferrer">${esc(sh.privacy)}</a><span aria-hidden="true">·</span><a href="${signInHelpUrl(i.lang)}">${esc(sh.help)}</a></nav></footer>
</div>
</div>
<aside class="panel"><div><p class="p1">${esc(panelTitle)}</p><p class="p2">${esc(panelBody)}</p></div></aside>
</div>
</body>
</html>`;
}

const GLOBE_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9S14.5 18.3 12 21c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>';

export function renderSignInPage({
  lang,
  product,
  returnTo,
  showChatSignup = false,
}: SignInPageInput): string {
  const c = COPY[lang];
  const other: SignInLang = lang === 'ar' ? 'en' : 'ar';
  // `<` is escaped inside the JSON data block so no sentence can ever close the script element.
  const msgs = JSON.stringify(MESSAGES[lang]).replace(/</g, '\\u003c');
  const body = `<section id="step-password">
<h1>${esc(c.title)}</h1>
<p class="sub">${esc(c.subtitle[product])}</p>
<noscript><p class="alert">${esc(c.noscript)}</p></noscript>
<p class="late" id="late">${esc(PAGE_NOT_READY_COPY[lang].waiting)}</p>
<p class="alert" id="error" role="alert" tabindex="-1" hidden></p>
<form id="password-form" method="post" novalidate>
<div class="field"><label for="email">${esc(c.email)}</label>
<input id="email" name="email" type="email" autocomplete="username" inputmode="email" dir="ltr" required maxlength="254"></div>
<div class="field"><label for="password">${esc(c.password)}</label>
<input id="password" name="password" type="password" autocomplete="current-password" dir="ltr" required maxlength="200">
<p class="row"><a href="${STORE}/forgot-password">${esc(c.forgot)}</a></p></div>
<button type="submit" data-label="${esc(c.signIn)}">${esc(c.signIn)}</button>
</form>
<p class="alt"><a class="outline" href="${esc(`${STORE}/login${carry(product, returnTo)}`)}">${esc(c.passkey)}</a></p>
<p class="switch" id="pk-lost-row" hidden><button type="button" class="link" id="pk-lost">${esc(c.lostLink)}</button></p>
${switchLineHtml(c, product, returnTo, showChatSignup)}
</section>
<section id="step-mfa" hidden>
<h1>${esc(c.mfaTitle)}</h1>
<p class="sub" id="mfa-hint" data-totp="${esc(c.mfaSubtitle)}" data-backup="${esc(c.mfaBackupSubtitle)}">${esc(c.mfaSubtitle)}</p>
<p class="alert" id="mfa-error" role="alert" tabindex="-1" hidden></p>
<form id="mfa-form" method="post" novalidate>
<div class="field"><label for="mfa-code">${esc(c.mfaCode)}</label>
<input id="mfa-code" name="code" type="text" autocomplete="one-time-code" inputmode="numeric" dir="ltr" required maxlength="6"></div>
<button type="submit" data-label="${esc(c.mfaVerify)}">${esc(c.mfaVerify)}</button>
</form>
<p class="switch"><button type="button" class="link" id="mfa-toggle" data-totp="${esc(c.mfaBackupLink)}" data-backup="${esc(c.mfaTotpLink)}">${esc(c.mfaBackupLink)}</button></p>
<p class="switch"><button type="button" class="link" id="mfa-lost">${esc(c.lostLink)}</button></p>
<p class="switch"><button type="button" class="link" id="mfa-back">${esc(c.back)}</button></p>
</section>
<section id="step-recovery" hidden>
<p class="alert rec-alert" id="rec-error" role="alert" tabindex="-1" hidden></p>
<div data-phase="start">
<h1 data-passkey="${esc(c.pkRecTitle)}">${esc(c.recTitle)}</h1>
<p class="sub" data-passkey="${esc(c.pkRecIntro)}">${esc(c.recIntro)}</p>
<p class="sub">${esc(c.recPasskeys)}</p>
<form id="rec-start-form" method="post" novalidate>
<button type="submit" data-label="${esc(c.recSend)}">${esc(c.recSend)}</button>
</form>
</div>
<div data-phase="code" hidden>
<h1>${esc(c.recCodeTitle)}</h1>
<p class="sub">${esc(c.recCodeIntro)}</p>
<form id="rec-confirm-form" method="post" novalidate>
<div class="field"><label for="rec-code">${esc(c.recCodeLabel)}</label>
<input id="rec-code" name="code" type="text" autocomplete="one-time-code" inputmode="numeric" dir="ltr" required maxlength="6"></div>
<button type="submit" data-label="${esc(c.recConfirm)}">${esc(c.recConfirm)}</button>
</form>
</div>
<div data-phase="wait" hidden>
<h1>${esc(c.recWaitTitle)}</h1>
<p class="sub">${esc(c.recWaitAt)} <time id="rec-at" dir="auto"></time></p>
<p class="sub" data-passkey="${esc(c.pkRecWaitIntro)}">${esc(c.recWaitIntro)}</p>
<p class="sub">${esc(c.recPasskeys)}</p>
<form id="rec-finish-form" method="post" novalidate>
<div class="field"><label for="rec-code2">${esc(c.recCodeLabel)}</label>
<input id="rec-code2" name="code" type="text" autocomplete="one-time-code" inputmode="numeric" dir="ltr" required maxlength="6"></div>
<button type="submit" data-label="${esc(c.recFinish)}" data-passkey="${esc(c.pkRecFinish)}">${esc(c.recFinish)}</button>
</form>
</div>
<div data-phase="link" hidden>
<h1>${esc(c.recLinkTitle)}</h1>
<p class="sub" data-passkey="${esc(c.pkLinkIntro)}">${esc(c.recLinkIntro)}</p>
<form id="rec-link-form" method="post" novalidate>
<button type="submit" data-label="${esc(c.recCancel)}">${esc(c.recCancel)}</button>
</form>
</div>
<div data-phase="dead" hidden>
<h1>${esc(c.recDeadTitle)}</h1>
</div>
<div data-phase="done" hidden>
<h1 data-passkey="${esc(c.pkDoneTitle)}">${esc(c.recDoneTitle)}</h1>
<p class="sub" data-passkey="${esc(c.pkDoneIntro)}">${esc(c.recDoneIntro)}</p>
<p class="sub" data-app-only>${esc(c.recDonePasskeys)}</p>
</div>
<div data-phase="cancelled" hidden>
<h1>${esc(c.recCancelledTitle)}</h1>
<p class="sub" data-passkey="${esc(c.pkCancelledIntro)}">${esc(c.recCancelledIntro)}</p>
</div>
<p class="switch"><button type="button" class="link" id="rec-back">${esc(c.back)}</button></p>
</section>
<script type="application/json" id="messages">${msgs}</script>`;
  return authShellHtml({
    lang,
    product,
    docTitle: c.docTitle[product],
    scripts: '<script src="/sign-in.js" defer></script>',
    langHref: `/login${carry(product, returnTo, { lang: other })}`,
    skip: c.skip,
    switchTo: c.switchTo,
    mainAttrs: `data-return="${esc(returnTo)}" data-store="${esc(STORE)}"`,
    body,
  });
}

/** CSP for the page: only this Worker's own script, style and endpoints; no form ever submits without the script. */
export const SIGN_IN_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  `img-src https://${BRAND.domains.marketing}`,
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * For every HTML page of this Worker. `no-transform`: Cloudflare then does not add its Web Analytics script, which the page's CSP
 * (rightly) blocks and the browser logs as an error. It also turns off edge compression for the page itself, a few KB; the
 * script and style files are separate responses and stay compressed. Ruling ACCOUNTS-NO-BEACON-1.
 */
export const HTML_CACHE_CONTROL = 'no-store, no-transform';

export const SIGN_IN_PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': HTML_CACHE_CONTROL,
  Vary: 'Accept-Language',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': SIGN_IN_PAGE_CSP,
};

export const SIGN_IN_CSS = `${surfaceCss('/fonts')}
/* The auth shell (UIUX B1.1): cream form column, night panel from 1024px. Tokens are the foundation's (--ebda-*: night, gold, lift, cream,
   control 12, control-lg 44, display 30); this Worker cannot import the CSS file, so the values are repeated here and pinned by a test. */
:root{--night:${BRAND.colors.night};--gold:${BRAND.colors.gold};--lift:${BRAND.colors.lift};--cream:${CREAM};--fg:#231f1d;--muted:#6b625b;--ink:#6f5222;--line:#e6e1da;--field-line:#8a8178;--panel:${CREAM.toLowerCase()};--bad:#b01c1c;--good:#166347;--radius:12px}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-block-size:100dvh;background:var(--cream);color:var(--fg);font:400 1rem/1.6 "IBM Plex Sans Arabic",ui-sans-serif,system-ui,-apple-system,"Segoe UI","Noto Sans Arabic",Tahoma,sans-serif}
a{color:var(--ink);text-underline-offset:.22em;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:6px}
.skip{position:absolute;inset-inline-start:-9999px}
.skip:focus{inset-inline-start:16px;top:12px;background:#fff;padding:8px 12px;border-radius:8px;z-index:2}
.shell{display:flex;flex-direction:column;min-block-size:100dvh}
.col{flex:1;display:flex;padding:24px 16px 0}
.inner{inline-size:100%;max-inline-size:400px;margin-inline:auto;display:flex;flex-direction:column}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;block-size:40px}
.brand{display:inline-flex;align-items:center;gap:10px;min-block-size:44px;margin-block:-2px;color:var(--fg);text-decoration:none;font-size:1.125rem;font-weight:600;white-space:nowrap}
.lang{display:inline-flex;align-items:center;gap:8px;block-size:44px;padding-inline:14px;border:1px solid var(--line);border-radius:var(--radius);background:#fff;color:var(--fg);text-decoration:none;font-size:.875rem;font-weight:500;white-space:nowrap}
main{flex:1;display:flex;flex-direction:column;padding-block:32px}
section{display:flex;flex-direction:column}
h1{margin:0;font-size:1.875rem;line-height:44px;font-weight:600}
.sub{margin:8px 0 0;color:var(--muted);text-wrap:pretty}
.hint{margin:0;color:var(--muted);font-size:.875rem}
form{display:flex;flex-direction:column;gap:16px;margin-block-start:24px}
.field{display:flex;flex-direction:column;gap:6px}
label{font-size:.875rem;font-weight:500}
input{inline-size:100%;block-size:44px;padding-inline:12px;background:var(--panel);color:var(--fg);border:1px solid var(--field-line);border-radius:var(--radius);font:inherit;font-size:1rem}
input:focus{border-color:var(--gold);outline:2px solid var(--gold);outline-offset:0}
input[aria-invalid=true]{border-color:var(--bad)}
.row{margin:0;font-size:.875rem}
.row a{display:inline-flex;align-items:center;min-block-size:44px}
button[type=submit],.outline{display:inline-flex;align-items:center;justify-content:center;inline-size:100%;block-size:44px;border-radius:var(--radius);font:inherit;font-size:1rem;font-weight:500;text-decoration:none}
button[type=submit]{background:var(--gold);color:var(--night);border:0;cursor:pointer}
button[type=submit]:hover{background:var(--lift)}
button[disabled]{opacity:.5;cursor:progress}
.late{visibility:hidden;max-height:0;margin:0;overflow:hidden;animation:late 1ms linear 6s forwards!important}
.late[hidden]{display:none}
@keyframes late{to{visibility:visible;max-height:20rem;margin-bottom:1rem}}
.outline{border:1px solid var(--line);background:#fff;color:var(--fg)}
.alt{margin:16px 0 0}
.link{background:none;border:0;padding:0;color:var(--ink);font:inherit;text-decoration:underline;text-underline-offset:.22em;cursor:pointer;min-block-size:44px}
.switch{margin:24px 0 0;display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-block-size:44px;font-size:.875rem;color:var(--muted)}
.switch a{display:inline-flex;align-items:center;min-block-size:44px}
.alert{margin:24px 0 0;padding:12px 16px;border-radius:var(--radius);background:#fbeceb;color:var(--bad);font-size:.875rem}
form .alert,.alert+form{margin-block-start:16px}
.rules{margin:8px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px;font-size:.875rem;color:var(--muted)}
.rules li{display:flex;align-items:center;gap:8px}
.rules li::before{content:"";flex:none;inline-size:14px;block-size:14px;border:1.5px solid currentColor;border-radius:50%}
.rules li.met{color:var(--good)}
.rules li.met::before{background:var(--good);border-color:var(--good);box-shadow:inset 0 0 0 3px var(--cream)}
.rules li.bad{color:var(--bad)}
.rules li.bad::before{background:var(--bad);border-color:var(--bad);box-shadow:inset 0 0 0 4px var(--cream)}
.pw{position:relative}
/* The input is LTR on its own (Latin password) while the button sits at the page's logical end: left in Arabic, right in English, so the padding goes on the button's physical side. */
html[dir=rtl] .pw input{padding-left:48px}
html[dir=ltr] .pw input{padding-right:48px}
.pw button{position:absolute;inset-block-start:0;inset-inline-end:0;inline-size:44px;block-size:44px;display:flex;align-items:center;justify-content:center;background:none;border:0;color:var(--muted);cursor:pointer;border-radius:var(--radius)}
.pw svg{inline-size:20px;block-size:20px}
.pw .off,.pw[data-shown] .on{display:none}
.pw[data-shown] .off{display:block}
footer{padding-block:8px}
footer nav.legal{display:flex;flex-wrap:wrap;align-items:center;column-gap:16px;color:var(--muted);font-size:.875rem}
footer nav.legal a{display:inline-flex;align-items:center;min-block-size:44px;color:var(--muted);text-decoration:none}
footer nav.legal a:hover{color:var(--fg)}
.rec-alert{margin:0 0 16px}
#rec-at{color:var(--fg);font-weight:600}
.sr{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.panel{display:none}
[hidden]{display:none!important}
.hp{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (min-width:640px){input{block-size:40px;font-size:.875rem}.lang{block-size:40px}#step-recovery input{block-size:44px}}
@media (min-width:1024px){
.shell{flex-direction:row}
.col{flex:1 1 0;padding:32px}
main{justify-content:center}
.panel{display:flex;flex:1 1 0;align-items:center;padding-inline:48px;background:var(--night);color:var(--cream)}
.panel div{inline-size:100%;max-inline-size:360px}
.p1{margin:0;font-size:1.5rem;line-height:32px;font-weight:600}
.p2{margin:8px 0 0;color:rgba(250,248,243,.7)}
}
@media (prefers-reduced-motion:no-preference){a,button,input{transition:color 150ms var(--ease,ease),background-color 150ms var(--ease,ease),border-color 150ms var(--ease,ease)}}
`;

/**
 * The page's behaviour. Plain script (no build step), served as /sign-in.js. It mirrors the Store sign-in: the same
 * request bodies, the same refusal-to-sentence mapping (`signInMessageKey`), the same outcomes.
 */
export const SIGN_IN_JS = `(function () {
  'use strict';
  var main = document.getElementById('main');
  if (!main) return;
  var msgs = JSON.parse(document.getElementById('messages').textContent || '{}');
  var dest = main.getAttribute('data-return') || '';
  var store = main.getAttribute('data-store') || '';
  var challenge = null;
  var backup = false;
  var $ = function (id) { return document.getElementById(id); };
  $('late').hidden = true;

  function go(url) {
    // The server validated the destination; this only refuses anything that is not an absolute https URL.
    if (/^https:\\/\\//i.test(url)) window.location.assign(url);
  }
  function keyFor(status, code) {
    if (code === 'EMAIL_NOT_VERIFIED') return 'emailNotVerified';
    if (status === 429 || code === 'ACCOUNT_LOCKED' || code === 'TOO_MANY_ATTEMPTS') return 'tooManyAttempts';
    if (code === 'INVALID_CODE' || code === 'INVALID_CHALLENGE') return 'invalidCode';
    if (status === 401 || status === 403) return 'invalidCredentials';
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
  // pq-allow(duplicate-helper): twin of apps/accounts/src/signup-page.ts (a served script cannot share code with another page's script)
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
  function finish(data) {
    // A platform admin without a second factor enrols one first (as on the Store sign-in); the return waits.
    go(data && data.mfaEnrollmentRequired ? store + '/account/security' : dest);
  }
  function showStep(mfa) {
    $('step-password').hidden = mfa;
    $('step-mfa').hidden = !mfa;
    $(mfa ? 'mfa-code' : 'email').focus();
  }
  function setBackup(on) {
    backup = on;
    var input = $('mfa-code');
    input.value = '';
    input.setAttribute('inputmode', on ? 'text' : 'numeric');
    input.maxLength = on ? 10 : 6;
    $('mfa-hint').textContent = $('mfa-hint').getAttribute(on ? 'data-backup' : 'data-totp');
    $('mfa-toggle').textContent = $('mfa-toggle').getAttribute(on ? 'data-backup' : 'data-totp');
  }

  $('password-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var err = $('error');
    var email = $('email').value.trim();
    var password = $('password').value;
    if (!email || !password) return;
    err.hidden = true;
    challenge = null;
    $('pk-lost-row').hidden = true;
    busy(form, true, 'signingIn');
    post('/login', { email: email, password: password, aud: 'store' }).then(function (res) {
      if (!res.r.ok || !res.j || !res.j.success) return say(err, refusal(res));
      var d = res.j.data || {};
      if (d.mfaRequired) {
        challenge = d.challenge;
        $('password').value = '';
        setBackup(false);
        $('mfa-error').hidden = true;
        return showStep(true);
      }
      if (d.secondFactorRequired) {
        // A challenge comes only for an account that may start the slow reset; a platform admin gets none.
        if (!d.challenge) return say(err, 'adminNeedsSecondFactor');
        challenge = d.challenge;
        $('password').value = '';
        $('pk-lost-row').hidden = false;
        return say(err, 'passkeyNeeded');
      }
      finish(d);
    }, function () { say(err, 'loginFailed'); }).then(function () { busy(form, false); });
  });

  $('mfa-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var err = $('mfa-error');
    var code = $('mfa-code').value.trim();
    if (!code || !challenge) return;
    err.hidden = true;
    busy(form, true, 'verifying');
    var body = backup ? { challenge: challenge, backupCode: code } : { challenge: challenge, code: code };
    post('/login/mfa', body).then(function (res) {
      if (!res.r.ok || !res.j || !res.j.success) return say(err, refusal(res));
      finish(res.j.data);
    }, function () { say(err, 'mfaVerifyFailed'); }).then(function () { busy(form, false); });
  });

  var lang = document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en';
  var recovery = null;
  var SIX = /^\\d{6}$/;
  function phase(name) {
    var box = $('step-recovery');
    box.querySelectorAll('[data-phase]').forEach(function (d) { d.hidden = d.getAttribute('data-phase') !== name; });
    $('rec-error').hidden = true;
    var f = box.querySelector('[data-phase="' + name + '"] input');
    if (f) f.focus();
  }
  // An account with only a passkey reads about its passkeys, never about an authenticator app's two-step sign-in.
  function setKind(passkey) {
    var box = $('step-recovery');
    box.querySelectorAll('[data-passkey]').forEach(function (el) {
      if (!el.hasAttribute('data-app')) el.setAttribute('data-app', el.textContent);
      var text = el.getAttribute(passkey ? 'data-passkey' : 'data-app');
      el.textContent = text;
      if (el.hasAttribute('data-label')) el.setAttribute('data-label', text);
    });
    box.querySelector('[data-app-only]').hidden = passkey;
  }
  // the step the reset was opened from, so "back" returns there
  var opener = 'step-mfa';
  function showRecovery(on) {
    $(opener).hidden = on;
    $('step-recovery').hidden = !on;
    if (on) phase('start');
  }
  function when(iso) {
    return new Date(iso).toLocaleString(lang, { numberingSystem: 'latn', dateStyle: 'medium', timeStyle: 'short' });
  }
  function recPost(path, code) {
    return post('/mfa/recovery/' + path, code === undefined ? { challenge: challenge } : { recovery: recovery, code: code });
  }
  function recRefused(res) {
    // Why this account cannot start a reset yet (password sign-in only, password at least 7 days old), with the date.
    var code = res.j && res.j.error && res.j.error.code;
    if (code === 'RECOVERY_NEEDS_PASSWORD' || code === 'RECOVERY_PASSWORD_TOO_NEW') {
      var from = res.j.error.availableFrom;
      var box = $('rec-error');
      var key = code === 'RECOVERY_PASSWORD_TOO_NEW' ? 'recPasswordNew' : from ? 'recNeedsPasswordFrom' : 'recNeedsPassword';
      // the sentences that take a date end with it
      box.textContent = msgs[key] + (from ? ' ' + when(from) + '.' : '');
      box.hidden = false;
      return box.focus();
    }
    // The sign-in behind this step ran out: only the password step can start again.
    if (!res.j || !res.j.error || res.j.error.code !== 'INVALID_CHALLENGE') return say($('rec-error'), refusal(res));
    challenge = recovery = null;
    $('pk-lost-row').hidden = true;
    $('step-recovery').hidden = true;
    showStep(false);
    say($('error'), 'signInAgain');
  }
  $('mfa-lost').addEventListener('click', function () { opener = 'step-mfa'; setKind(false); showRecovery(true); });
  $('pk-lost').addEventListener('click', function () { opener = 'step-password'; setKind(true); showRecovery(true); });
  $('rec-back').addEventListener('click', function () {
    if (challenge) return showRecovery(false);
    // came in by the mail's button: there is no sign-in behind this step, so back means the password step
    $('step-recovery').hidden = true;
    showStep(false);
  });
  $('rec-start-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    busy(form, true, 'recSending');
    recPost('start').then(function (res) {
      if (!res.r.ok || !res.j || !res.j.success) return recRefused(res);
      recovery = res.j.data.recovery;
      // A request from an earlier visit is still waiting: straight to its finish / cancel step.
      if (!res.j.data.eligibleAt) return phase('code');
      $('rec-at').textContent = when(res.j.data.eligibleAt);
      phase('wait');
    }, function () { say($('rec-error'), 'serverError'); }).then(function () { busy(form, false); });
  });
  $('rec-confirm-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var code = $('rec-code').value.trim();
    if (!SIX.test(code)) return say($('rec-error'), 'invalidCode');
    busy(form, true, 'verifying');
    recPost('confirm', code).then(function (res) {
      // The mail that tells the owner could not be sent, so the request is closed: back to asking for a new code.
      if (res.r.status === 503) phase('start');
      if (!res.r.ok || !res.j || !res.j.success) return recRefused(res);
      $('rec-at').textContent = when(res.j.data.eligibleAt);
      $('rec-code2').value = code;
      phase('wait');
    }, function () { say($('rec-error'), 'serverError'); }).then(function () { busy(form, false); });
  });
  $('rec-finish-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var code = $('rec-code2').value.trim();
    if (!SIX.test(code)) return say($('rec-error'), 'invalidCode');
    busy(form, true, 'verifying');
    recPost('complete', code).then(function (res) {
      if (res.r.status === 403 && res.j && res.j.error && res.j.error.code === 'RECOVERY_WAITING') {
        var at = when(res.j.error.eligibleAt);
        $('rec-at').textContent = at;
        var box = $('rec-error');
        box.textContent = (msgs.recWaiting || '') + ' ' + at;
        box.hidden = false;
        return box.focus();
      }
      if (!res.r.ok || !res.j || !res.j.success) return recRefused(res);
      // the sign-in behind the reset is over: "back" goes to a clean password step
      challenge = recovery = null;
      $('pk-lost-row').hidden = true;
      $('error').hidden = true;
      phase('done');
    }, function () { say($('rec-error'), 'serverError'); }).then(function () { busy(form, false); });
  });
  // The cancel mail's button: its secret sits in the URL fragment, which never reaches a server. Opening changes nothing
  // (mail scanners open links); only the button below sends it. It is taken out of the address bar and the history at once.
  var cancelSecret = null;
  function openCancelLink() {
    var found = /^#cancel=([A-Za-z0-9_-]+)$/.exec(window.location.hash);
    if (!found) return;
    cancelSecret = found[1];
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    $('step-password').hidden = true;
    $('step-mfa').hidden = true;
    $('step-recovery').hidden = false;
    setKind(/[?&]passkey=1/.test(window.location.search));
    phase('link');
  }
  $('rec-link-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var button = e.currentTarget.querySelector('button');
    button.disabled = true;
    post('/mfa/recovery/cancel', { secret: cancelSecret }).then(function (res) {
      if (res.r.ok && res.j && res.j.success) return phase('cancelled');
      if (res.r.status === 400) return phase('dead');
      say($('rec-error'), refusal(res));
    }, function () { say($('rec-error'), 'serverError'); }).then(function () { button.disabled = false; });
  });
  window.addEventListener('hashchange', openCancelLink);
  openCancelLink();

  $('mfa-toggle').addEventListener('click', function () { setBackup(!backup); });
  $('mfa-back').addEventListener('click', function () {
    challenge = null;
    $('error').hidden = true;
    showStep(false);
  });
})();
`;
