// Client-side mirrors of the signup rules the API enforces
// (apps/api/src/services/merchant-signup.service.ts), so the form can answer
// instantly. The API stays the authority; these only avoid a round trip.
import {
  isPasswordAcceptable,
  isValidEgyptianMobile,
  isValidEmail,
  PASSWORD_MAX_LENGTH,
} from '@ebda/shared';

/** The shared policy (@ebda/shared password-policy) plus its 128-character ceiling. */
export function isStrongPassword(password: string): boolean {
  return isPasswordAcceptable(password);
}

/**
 * Which refusal an unacceptable password gets: a password over the ceiling meets every checklist row, so "does not meet every
 * requirement" would be false; it gets its own length sentence instead (the same split the storefront makes).
 */
export function passwordRefusalKey(password: string): 'passwordTooLong' | 'passwordWeak' {
  return password.length > PASSWORD_MAX_LENGTH ? 'passwordTooLong' : 'passwordWeak';
}

export interface SignupFields {
  name: string;
  email: string;
  phone: string;
  password: string;
}

export type SignupErrorKey =
  | 'nameRequired'
  | 'emailInvalid'
  | 'emailDisposable'
  | 'passwordWeak'
  | 'phoneRequired'
  | 'phoneInvalid';

export function validateSignup(
  f: SignupFields
): Partial<Record<keyof SignupFields, SignupErrorKey>> {
  const errors: Partial<Record<keyof SignupFields, SignupErrorKey>> = {};
  if (!f.name.trim()) errors.name = 'nameRequired';
  if (!isValidEmail(f.email.trim())) errors.email = 'emailInvalid';
  if (!isStrongPassword(f.password)) errors.password = 'passwordWeak';
  if (!f.phone.trim()) errors.phone = 'phoneRequired';
  else if (!isValidEgyptianMobile(f.phone)) errors.phone = 'phoneInvalid';
  return errors;
}

/** `250` / `250.5` / `٢٥٠` -> piastres, or null when not a positive amount. */
export function egpToPiastres(input: string): number | null {
  const ascii = input
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace('٫', '.')
    .replace(',', '.')
    .trim();
  if (!/^\d+(\.\d{1,2})?$/.test(ascii)) return null;
  const piastres = Math.round(parseFloat(ascii) * 100);
  return piastres > 0 ? piastres : null;
}
