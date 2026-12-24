/**
 * ERROR_AR / ERROR_EN: the fallback text for an API error code (UX:C-1, BE:E-2 client side).
 *
 * `apiRequest` applies it, so no page edits `error.message` by hand. Order of precedence, decided in
 * `resolveErrorMessage`: (1) the server's own `details.messageAr/messageEn` (done by `localizedApiMessage`
 * before this runs), (2) server text that is already Arabic in an Arabic UI, (3) this map by `error.code`,
 * (4) this map by HTTP status class, (5) in the Arabic UI the generic REQUEST_FAILED sentence. English server text is
 * NEVER shown in the Arabic UI, and a 5xx's server text ("Internal server error") is shown in NEITHER language
 * (2026-11-10: the onboarding photo upload printed it raw on the Arabic page, Ruling ADMIN-ERR-1).
 */

import { refusalArabic } from './refusal-ar';

export type ErrorLocale = 'ar' | 'en';

export const ERROR_AR: Record<string, string> = {
  REFUND_ABOVE_CAP: 'المبلغ أكبر من اللي ينفع يترد. مفيش حاجة اتسجّلت.',
  REFUND_BELOW_DUE: 'المبلغ أقل من المستحق على البنود المعلّمة. مفيش حاجة اتسجّلت.',
  REFUND_AMOUNT_UNCONFIRMED:
    'الرقم المطلوب تأكيده اتغيّر أو الصفحة قديمة. حدّث الصفحة وراجع الرقم وجرّب تاني. مفيش حاجة اتسجّلت.',
  RATE_LIMITED: 'بتعمل طلبات كتير ورا بعض. استنى دقيقة وجرّب تاني.',
  NETWORK_ERROR: 'مفيش اتصال بالنت دلوقتي. اتأكد من الاتصال وجرّب تاني.',
  PARSE_ERROR: 'السيرفر رد برد مش مفهوم. جرّب تاني بعد شوية.',
  VALIDATION_ERROR: 'فيه بيانات ناقصة أو غلط. راجع الخانات وجرّب تاني.',
  STEP_UP_REQUIRED: 'لأمانك، لازم تأكّد إنك إنت قبل التغيير ده. ماحصلش أي تغيير وإنت لسه داخل.',
  STEP_UP_CONFIRMED_RETRY:
    'اتأكّدنا إنك إنت. دوس على الزرار تاني عشان تكمّل، وكل اللي كتبته لسه موجود.',
  IMPERSONATION_FORBIDDEN: 'الإجراء ده مش متاح وإنت بتتصفّح بحساب العميل.',
  MFA_ENROLLMENT_REQUIRED:
    'فعّل التحقق بخطوتين (تطبيق مصادقة أو مفتاح مرور) قبل ما تشتغل على المتجر ده.',

  NOT_FOUND: 'مش لاقيين اللي بتدوّر عليه. ممكن يكون اتمسح أو اتنقل.',
  FORBIDDEN: 'مش مسموحلك تعمل ده. كلّم صاحب المتجر لو محتاج الصلاحية.',
  SERVER_ERROR: 'حصلت مشكلة عندنا. جرّب تاني بعد شوية.',
  INTERNAL_ERROR: 'حصلت مشكلة عندنا. جرّب تاني بعد شوية.',
  REQUEST_FAILED: 'الطلب ما اتمّش. جرّب تاني، ولو المشكلة فضلت كلّمنا.',
  INSTAPAY_PAYEE_REQUIRED:
    'إنستاباي محتاج عنوان أو رقم موبايل يتحوّل عليه. لو عايز تمسح الاتنين، اقفل إنستاباي الأول.',
  INSTAPAY_HANDLE_INVALID:
    'عنوان إنستاباي شكله غلط. اكتبه زي ما بيظهر في تطبيق إنستاباي، مثلاً name@bank.',
  INSTAPAY_PHONE_INVALID: 'رقم الموبايل لازم يكون رقم مصري، مثلاً 01012345678.',
  UNAUTHORIZED: 'الجلسة خلصت. سجّل دخول تاني وكمّل.',
  CONFLICT: 'فيه حاجة تانية بنفس البيانات دي. غيّر اللي كتبته وجرّب تاني.',
  CARD_BILLING_DISABLED: 'الدفع بالكارت مش متاح على «ابدأ ستور» دلوقتي. ادفع بإنستاباي بدل كده.',
  BARCODE_IN_USE: 'الباركود ده مستخدم في منتج أو متغير تاني في متجرك. اكتب باركود مختلف.',
  BARCODE_INVALID: 'الباركود مش صحيح. اكتب EAN-13 أو UPC-A صحيح، أو كود حروف وأرقام لحد 100 خانة.',
};

export const ERROR_EN: Record<string, string> = {
  RATE_LIMITED: 'Too many requests in a row. Wait a minute and try again.',
  NETWORK_ERROR: 'No connection right now. Check your internet and try again.',
  PARSE_ERROR: 'The server sent a reply we could not read. Try again in a moment.',
  VALIDATION_ERROR: 'Some details are missing or wrong. Check the fields and try again.',
  STEP_UP_REQUIRED:
    'For your security, confirm it is you before this change. Nothing was changed and you are still signed in.',
  STEP_UP_CONFIRMED_RETRY:
    'Confirmed. Press the button once more to finish; everything you typed is still here.',
  IMPERSONATION_FORBIDDEN: 'This action is not available while you are viewing as another account.',
  MFA_ENROLLMENT_REQUIRED:
    'Set up two-factor sign-in (an authenticator app or a passkey) before working on this store.',

  NOT_FOUND: 'We could not find what you were looking for. It may have been deleted or moved.',
  FORBIDDEN: 'You are not allowed to do this. Ask the store owner for access.',
  SERVER_ERROR: 'Something went wrong on our side. Try again in a moment.',
  INTERNAL_ERROR: 'Something went wrong on our side. Try again in a moment.',
  REQUEST_FAILED: 'That did not go through. Try again, and contact us if it keeps happening.',
  INSTAPAY_PAYEE_REQUIRED:
    'InstaPay needs an address or a mobile number to be paid to. Turn InstaPay off first if you want to clear them both.',
  INSTAPAY_HANDLE_INVALID:
    'The InstaPay address looks wrong. Write it exactly as the InstaPay app shows it, like name@bank.',
  INSTAPAY_PHONE_INVALID:
    'The mobile number should be an Egyptian mobile number, like 01012345678.',
  UNAUTHORIZED: 'Your session ended. Sign in again to continue.',
  CONFLICT: 'Something with these details already exists. Change them and try again.',
  CARD_BILLING_DISABLED:
    'Card payments are not available on Ebda Store right now. Pay by InstaPay instead.',
  BARCODE_IN_USE:
    'This barcode already belongs to another product or variant in your store. Use a different one.',
  BARCODE_INVALID:
    'That barcode is not valid. Use a correct EAN-13 or UPC-A, or a Code 128 text of up to 100 characters.',
};

const ARABIC_LETTERS = /[؀-ۿ]/;

/** Codes whose server text is a developer string, replaced in BOTH languages. */
const DEVELOPER_TEXT_CODES = [
  'NETWORK_ERROR',
  'PARSE_ERROR',
  'SERVER_ERROR',
  'INTERNAL_ERROR',
  // The API text says "Sign in again", which the admin no longer asks (Ruling STEP-UP-KEEP-SESSION-1): our sentence wins.
  'STEP_UP_REQUIRED',
  'STEP_UP_CONFIRMED_RETRY',
];

/** Codes that name a duplicate: TAG_EXISTS, SLUG_TAKEN, DUPLICATE_CODE… */
// pq-allow(unused-export): test seam, imported by tests/unit/admin-refusal-arabic.test.ts
export const NAMES_THE_CLASH = /_(EXISTS|TAKEN)$|^DUPLICATE_/;

/** The generic code for an HTTP status when the API sent no code of its own. */
export function codeForStatus(status: number | undefined): string | null {
  if (status === undefined) return null;
  if (status === 0) return 'NETWORK_ERROR';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422) return 'VALIDATION_ERROR';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'SERVER_ERROR';
  return null;
}

/**
 * The message a merchant should see. `serverMessage` is whatever the API (or the localizer) produced;
 * `hasBilingualDetails` is true when it came from `details.messageAr/messageEn` and must win.
 */
export function resolveErrorMessage(args: {
  code: string | undefined;
  /** The HTTP status, when the caller has one (0 = no response). */
  status?: number;
  serverMessage: string;
  locale: ErrorLocale;
  hasBilingualDetails?: boolean;
}): string {
  const { code, status, serverMessage, locale, hasBilingualDetails } = args;
  if (hasBilingualDetails) return serverMessage;
  // The sentence for this exact refusal (refusal-ar.ts), where neither this map nor the status has one. Asked before the
  // Arabic check: an English refusal that quotes an Arabic product name is still English.
  // A 409 "already taken" code says what clashes, which the status's "something like this exists" does not.
  const uncovered =
    status === undefined ||
    (status < 500 &&
      (!codeForStatus(status) || (status === 409 && NAMES_THE_CLASH.test(code ?? ''))));
  if (locale === 'ar' && code && !ERROR_AR[code] && uncovered) {
    const own = refusalArabic(code, serverMessage);
    if (own) return own;
  }
  if (locale === 'ar' && ARABIC_LETTERS.test(serverMessage)) return serverMessage;
  const table = locale === 'ar' ? ERROR_AR : ERROR_EN;
  // A 5xx is always a server failure, whatever code it carries: its text is never shown.
  const key =
    status !== undefined && status >= 500
      ? code && DEVELOPER_TEXT_CODES.includes(code)
        ? code
        : 'SERVER_ERROR'
      : code && table[code]
        ? code
        : codeForStatus(status);
  if (key && table[key]) {
    // English locale keeps specific server text; only the codes whose server text is a developer string are replaced.
    if (locale === 'en' && !DEVELOPER_TEXT_CODES.includes(key) && serverMessage) {
      return serverMessage;
    }
    return table[key];
  }
  if (locale === 'ar' || !serverMessage) return table.REQUEST_FAILED;
  return serverMessage;
}
