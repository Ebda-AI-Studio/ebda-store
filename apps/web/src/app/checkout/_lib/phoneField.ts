import { isBlankPhone, isPlausiblePhone } from '@ebda/shared';

type T = (en: string, ar: string) => string;

const REQUIRED = (t: T) => t('Phone number is required', 'رقم الموبايل مطلوب');
const INVALID = (t: T) =>
  t(
    'Please enter a valid phone number (e.g. 01012345678)',
    'اكتب رقم موبايل صحيح (مثال: 01012345678)'
  );

/**
 * The checkout phone box, validated with the SAME shared rule the API applies to `shippingAddress.phone`
 * (normalise, then 7-15 digits), so the buyer sees the inline error before submitting. Spaces, dashes, brackets, Arabic
 * digits, a leading 00 and a trailing extension are fine. Pure (takes `t`) so it is unit tested without mounting the form.
 */
export function checkoutPhoneError(value: string, t: T): string | undefined {
  if (isBlankPhone(value)) return REQUIRED(t);
  return isPlausiblePhone(value) ? undefined : INVALID(t);
}

/** A phone box that may stay empty (the profile): only a typed number is checked, with the same shopper sentence. */
export function optionalPhoneError(value: string, t: T): string | undefined {
  return isBlankPhone(value) ? undefined : isPlausiblePhone(value) ? undefined : INVALID(t);
}

/** The API's field error for `shippingAddress.phone` (a Zod message) as shopper copy, never the raw English text. */
export function serverPhoneError(rawMsg: string, t: T): string {
  return /required/i.test(rawMsg) ? REQUIRED(t) : INVALID(t);
}
