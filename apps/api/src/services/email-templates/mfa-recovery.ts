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
 * Opening it changes nothing (mail scanners open links); the page asks, and only its button cancels.
 */
const cancelButton = (lang: 'en' | 'ar', secret: string, label: string) =>
  button(`${signInPage(lang)}#cancel=${encodeURIComponent(secret)}`, label);

/**
 * MFA lost-device recovery (MFA-RECOVERY-24H-1222). Two mails: the mailbox code, and (once the mailbox is proven) the notice that the
 * reset happens in 24 hours unless the owner cancels with the button in it. Master brand, like every identity-service mail.
 */
export const mfaRecoveryCodeTemplate = {
  subject: {
    en: (d: MfaRecoveryCodeData) =>
      d.purpose === 'cancel'
        ? 'Your two-step sign-in will be reset in 24 hours'
        : 'Your code to recover two-step sign-in',
    ar: (d: MfaRecoveryCodeData) =>
      d.purpose === 'cancel' ? 'التحقق بخطوتين هيتمسح بعد 24 ساعة' : 'كود استرجاع التحقق بخطوتين',
  },
  en: (d: MfaRecoveryCodeData) =>
    d.purpose === 'cancel'
      ? `
    <h2>Two-step sign-in will be reset in 24 hours</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Someone confirmed this mailbox to recover your account without the authenticator app. In 24 hours the authenticator and recovery codes will be removed and every session signed out, unless it is stopped.</p>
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
  `,
  ar: (d: MfaRecoveryCodeData) =>
    d.purpose === 'cancel'
      ? `
    <h2>التحقق بخطوتين هيتمسح بعد 24 ساعة</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>حد أكّد الإيميل ده عشان يسترجع حسابك من غير تطبيق المصادقة. بعد 24 ساعة هيتمسح التطبيق وأكواد الاسترجاع وكل الجلسات هتتقفل، إلا لو اتوقّف.</p>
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
  `,
};
