import { escapeHtml } from './_util';

export interface LoginCodeData {
  email: string;
  name: string;
  /** Six digits. Shown in the body (not in a link): the person types it into the sign-in page they are already on. */
  code: string;
  expiresInMinutes: number;
}

/**
 * Merchant sign-in by e-mailed code (canon decision 46). The code only opens a sign-in; money and credential changes still ask
 * for the password or a passkey. The copy says so, and tells the owner what to do if they did not ask.
 */
export const loginCodeTemplate = {
  subject: {
    en: (_d: LoginCodeData) => 'Your sign-in code',
    ar: (_d: LoginCodeData) => 'كود تسجيل الدخول بتاعك',
  },
  en: (d: LoginCodeData) => `
    <h2>Your sign-in code</h2>
    <p>Hi ${escapeHtml(d.name)},</p>
    <p>Enter this code on the sign-in page to open your account:</p>
    <p style="text-align: center; margin: 24px 0; font-size: 28px; letter-spacing: 6px;"><strong dir="ltr">${escapeHtml(d.code)}</strong></p>
    <p>It expires in ${d.expiresInMinutes} minutes and works once. If you did not ask for it, ignore this message and nobody gets in. If it keeps arriving, change your password.</p>
  `,
  ar: (d: LoginCodeData) => `
    <h2>كود تسجيل الدخول</h2>
    <p>مرحباً ${escapeHtml(d.name)}،</p>
    <p>اكتب الكود ده في صفحة تسجيل الدخول عشان تفتح حسابك:</p>
    <p style="text-align: center; margin: 24px 0; font-size: 28px; letter-spacing: 6px;"><strong dir="ltr">${escapeHtml(d.code)}</strong></p>
    <p>الكود بينتهي بعد ${d.expiresInMinutes} دقيقة وبيشتغل مرة واحدة. لو مش إنت اللي طلبته تجاهل الرسالة ومحدش هيدخل. لو بتوصلك كتير غيّر كلمة السر.</p>
  `,
};
