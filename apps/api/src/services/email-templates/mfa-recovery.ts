import { BRAND } from '@ebda/shared';
import { escapeHtml } from './_util';

export interface MfaRecoveryCodeData {
  email: string;
  name: string;
  /** `mailbox`: six digits typed into the page. `cancel`: the long secret of the button's link, never shown as text. */
  code: string;
  /** `mailbox`: the code that proves the mailbox; `cancel`: the notice whose button stops a waiting reset. */
  purpose: 'mailbox' | 'cancel';
  expiresInMinutes: number;
  /** The account's second step is a passkey and no authenticator app: the mail speaks of the passkey. */
  passkeyOnly?: boolean;
}

const codeBlock = (code: string) =>
  `<p style="text-align: center; margin: 24px 0; font-size: 28px; letter-spacing: 6px;"><strong dir="ltr">${escapeHtml(code)}</strong></p>`;

const button = (href: string, label: string) =>
  `<p style="text-align: center; margin: 24px 0;"><a href="${href}" class="button">${label}</a></p>`;
const signInPage = (lang: 'en' | 'ar') => `https://${BRAND.domains.accounts}/login?lang=${lang}`;
/** The normal sign-in page, in the mail's language. Never a code or a token in the link. */
const signInButton = (lang: 'en' | 'ar', label: string) => button(signInPage(lang), label);
/**
 * The ONE link that carries a secret (MFA-CANCEL-LINK-1222): in the fragment, so no server, Referer header or access log sees it.
 * Opening it changes nothing (mail scanners open links); the page asks, and only its button cancels. `passkey=1` only tells the
 * page which words to show; it is in the query so that a page that does not know it still cancels.
 */
const cancelButton = (lang: 'en' | 'ar', secret: string, label: string, passkeyOnly?: boolean) =>
  button(
    `${signInPage(lang)}${passkeyOnly ? '&passkey=1' : ''}#cancel=${encodeURIComponent(secret)}`,
    label
  );

/** Said in every cancel mail: the reset cannot tell which device was lost. */
const EVERY_PASSKEY = {
  en: 'All passkeys on the account will be removed, including those on devices you still have, because we cannot know which device was lost.',
  ar: 'كل مفاتيح المرور على الحساب هتتمسح، حتى اللي على أجهزة لسه معاك، لأننا مش بنقدر نعرف أنهي جهاز هو اللي ضاع.',
};

/** The two mails for an account that has a passkey and no authenticator app. */
const passkeyMail = {
  en: (d: MfaRecoveryCodeData) =>
    d.purpose === 'cancel'
      ? `
    <h2>Your passkeys will be removed in 24 hours</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Someone confirmed this mailbox to recover your account without your passkey. In 24 hours your passkeys will be removed and every session signed out, unless it is stopped.</p>
    <p>${EVERY_PASSKEY.en}</p>
    <p><strong>If this was not you, sign in now with your passkey.</strong> That stops it at once. Then change your password.</p>
    ${signInButton('en', 'Sign in')}
    <p>Can't sign in? Press the button below to cancel the request. You don't need your password or a code.</p>
    ${cancelButton('en', d.code, 'Cancel the request', true)}
    <p>If it was you, do nothing now, then finish within 24 hours after the wait ends. Signing in with your passkey or resetting your password also stops it.</p>
  `
      : `
    <h2>Recover your passkey sign-in</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Enter this code to start recovering your account without your passkey:</p>
    ${codeBlock(d.code)}
    <p>Enter it within ${d.expiresInMinutes} minutes to start. Keep this message: you will need the same code again after the 24 hour wait. Nothing changes before then, and we will email you again. If you did not ask for it, ignore this message.</p>
  `,
  ar: (d: MfaRecoveryCodeData) =>
    d.purpose === 'cancel'
      ? `
    <h2>مفاتيح المرور هتتمسح بعد 24 ساعة</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>حد أكّد الإيميل ده عشان يسترجع حسابك من غير مفتاح المرور. بعد 24 ساعة هتتمسح مفاتيح المرور وكل الجلسات هتتقفل، إلا لو اتوقّف.</p>
    <p>${EVERY_PASSKEY.ar}</p>
    <p><strong>لو مش إنت، ادخل دلوقتي بمفتاح المرور،</strong> وده هيوقّف الطلب على طول. وبعدها غيّر كلمة السر.</p>
    ${signInButton('ar', 'ادخل')}
    <p>مش قادر تدخل؟ دوس على الزرار اللي تحت عشان تلغي الطلب. مش محتاج كلمة السر ولا كود.</p>
    ${cancelButton('ar', d.code, 'ألغي الطلب', true)}
    <p>لو إنت اللي طلبت، متعملش حاجة دلوقتي، وكمّل خلال 24 ساعة بعد ما الانتظار يخلص. تسجيل الدخول بمفتاح المرور أو تغيير كلمة السر بيوقّفه برضه.</p>
  `
      : `
    <h2>استرجاع الدخول بمفتاح المرور</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>اكتب الكود ده عشان تبدأ تسترجع حسابك من غير مفتاح المرور:</p>
    ${codeBlock(d.code)}
    <p>اكتبه خلال ${d.expiresInMinutes} دقيقة عشان الطلب يبدأ. خلّي الرسالة دي معاك: هتحتاج نفس الكود تاني بعد انتظار الـ24 ساعة. مفيش حاجة هتتغيّر قبل كده، وهنبلّغك تاني. لو مش إنت اللي طلبته تجاهل الرسالة.</p>
  `,
};

/**
 * MFA lost-device recovery (MFA-RECOVERY-24H-1222). Two mails: the mailbox code, and (once the mailbox is proven) the notice that the
 * reset happens in 24 hours unless the owner cancels with the button in it. Master brand, like every identity-service mail.
 */
export const mfaRecoveryCodeTemplate = {
  subject: {
    en: (d: MfaRecoveryCodeData) => {
      if (d.passkeyOnly)
        return d.purpose === 'cancel'
          ? 'Your passkeys will be removed in 24 hours'
          : 'Your code to recover your passkey sign-in';
      return d.purpose === 'cancel'
        ? 'Your two-step sign-in will be reset in 24 hours'
        : 'Your code to recover two-step sign-in';
    },
    ar: (d: MfaRecoveryCodeData) => {
      if (d.passkeyOnly)
        return d.purpose === 'cancel'
          ? 'مفاتيح المرور هتتمسح بعد 24 ساعة'
          : 'كود استرجاع الدخول بمفتاح المرور';
      return d.purpose === 'cancel'
        ? 'التحقق بخطوتين هيتمسح بعد 24 ساعة'
        : 'كود استرجاع التحقق بخطوتين';
    },
  },
  en: (d: MfaRecoveryCodeData) => {
    if (d.passkeyOnly) return passkeyMail.en(d);
    return d.purpose === 'cancel'
      ? `
    <h2>Two-step sign-in will be reset in 24 hours</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Someone confirmed this mailbox to recover your account without the authenticator app. In 24 hours the authenticator and recovery codes will be removed and every session signed out, unless it is stopped.</p>
    <p>${EVERY_PASSKEY.en}</p>
    <p><strong>If this was not you, sign in now with your password and authenticator app.</strong> That stops it at once. Then change your password.</p>
    ${signInButton('en', 'Sign in')}
    <p>Can't use the app? Press the button below to cancel the request. You don't need your password or a code.</p>
    ${cancelButton('en', d.code, 'Cancel the request')}
    <p>If it was you, do nothing and finish after the 24 hours. Signing in with your authenticator or resetting your password also stops it.</p>
  `
      : `
    <h2>Recover two-step sign-in</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Enter this code to start recovering your account without the authenticator app:</p>
    ${codeBlock(d.code)}
    <p>It expires in ${d.expiresInMinutes} minutes and works once. Nothing changes right away: there is a 24 hour wait and we will tell you again. If you did not ask for it, ignore this message.</p>
  `;
  },
  ar: (d: MfaRecoveryCodeData) => {
    if (d.passkeyOnly) return passkeyMail.ar(d);
    return d.purpose === 'cancel'
      ? `
    <h2>التحقق بخطوتين هيتمسح بعد 24 ساعة</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>حد أكّد الإيميل ده عشان يسترجع حسابك من غير تطبيق المصادقة. بعد 24 ساعة هيتمسح التطبيق وأكواد الاسترجاع وكل الجلسات هتتقفل، إلا لو اتوقّف.</p>
    <p>${EVERY_PASSKEY.ar}</p>
    <p><strong>لو مش إنت، سجّل دخولك دلوقتي بكلمة السر وتطبيق المصادقة،</strong> وده هيوقّف الطلب على طول. وبعدها غيّر كلمة السر.</p>
    ${signInButton('ar', 'ادخل')}
    <p>مش قادر تستخدم التطبيق؟ دوس على الزرار اللي تحت عشان تلغي الطلب. مش محتاج كلمة السر ولا كود.</p>
    ${cancelButton('ar', d.code, 'ألغي الطلب')}
    <p>لو إنت اللي طلبت، متعملش حاجة وكمّل بعد الـ24 ساعة. تسجيل الدخول بتطبيق المصادقة أو تغيير كلمة السر بيوقّفه برضه.</p>
  `
      : `
    <h2>استرجاع التحقق بخطوتين</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>اكتب الكود ده عشان تبدأ تسترجع حسابك من غير تطبيق المصادقة:</p>
    ${codeBlock(d.code)}
    <p>الكود بينتهي بعد ${d.expiresInMinutes} دقيقة وبيشتغل مرة واحدة. مفيش حاجة بتتغيّر دلوقتي: فيه انتظار 24 ساعة وهنبلّغك تاني. لو مش إنت اللي طلبته تجاهل الرسالة.</p>
  `;
  },
};
