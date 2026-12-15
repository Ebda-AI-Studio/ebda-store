import { failedPasswordRules } from '@ebda/shared';
import { loadFailure } from './AccountLoadError';

type T = (en: string, ar: string) => string;

/**
 * Why something on the account pages was not saved and what to do now, chosen by the API's error CODE. The server's own message is
 * English and written for developers: it is never shown.
 */
export function saveErrorText(code: string | undefined, t: T): string {
  const failure = loadFailure(code);
  if (failure === 'signed-out')
    return t(
      'You have been signed out. Sign in again, then try once more.',
      'خرجت من حسابك. ادخل تاني وبعدين جرّب مرة كمان.'
    );
  if (failure === 'offline')
    return t(
      'We did not get an answer. Check your connection and try again.',
      'موصلناش رد. اتأكد من اتصالك بالإنترنت وجرّب تاني.'
    );
  switch (code) {
    case 'VALIDATION_ERROR':
      return t(
        'This was not saved. Check what you wrote and try again.',
        'البيانات متحفظتش. راجع اللي كتبته وجرّب تاني.'
      );
    case 'INVALID_PASSWORD':
      return t(
        'Your current password is not correct. Type it again.',
        'كلمة المرور الحالية مش صحيحة. اكتبها تاني.'
      );
    case 'RATE_LIMITED':
      return t(
        'Too many tries. Wait a few minutes, then try again.',
        'حاولت كتير. استنى كام دقيقة وجرّب تاني.'
      );
    case 'ORDER_NOT_CANCELLABLE':
      return t(
        'This order can no longer be cancelled here. Contact the store.',
        'الطلب ده مبقاش ينفع يتلغي من هنا. كلّم المتجر.'
      );
    case 'ORDER_ALREADY_PAID':
      return t(
        'This order is already paid. Ask the store for a return or a refund.',
        'الطلب ده مدفوع. كلّم المتجر عشان ترجّعه أو تسترد فلوسك.'
      );
    default:
      return t('This did not work. Try again.', 'الخطوة دي منفعتش. جرّب تاني.');
  }
}

/** The password rules of POST /auth/change-password, said before the form is sent. null = fine. */
export function newPasswordProblem(password: string, confirm: string, t: T): string | null {
  if (password !== confirm) return t('Passwords do not match.', 'كلمة المرور وتأكيدها مش زي بعض.');
  // WHAT is checked is the one shared policy (@ebda/shared password-policy), the same the API enforces: the first rule the
  // password misses is named here, in this page's wording. A rule added there needs a sentence here (the test pins it).
  const missed = failedPasswordRules(password)[0];
  if (!missed) return null;
  const [en, ar] = UNMET_SENTENCE[missed.id] ?? [
    'The new password does not meet the password rules.',
    'كلمة المرور الجديدة مش مطابقة لشروط كلمة المرور.',
  ];
  return t(en, ar);
}

const UNMET_SENTENCE: Record<string, readonly [string, string]> = {
  length: [
    'The new password needs at least 8 characters.',
    'كلمة المرور الجديدة لازم تكون 8 حروف أو أكتر.',
  ],
  upper: [
    'Add a capital letter (A to Z) to the new password.',
    'ضيف حرف إنجليزي كبير (A لحد Z) لكلمة المرور الجديدة.',
  ],
  lower: [
    'Add a small letter (a to z) to the new password.',
    'ضيف حرف إنجليزي صغير (a لحد z) لكلمة المرور الجديدة.',
  ],
  number: ['Add a number to the new password.', 'ضيف رقم لكلمة المرور الجديدة.'],
  special: [
    'Add a symbol, like ! or #, to the new password.',
    'ضيف رمز زي ! أو # لكلمة المرور الجديدة.',
  ],
};
