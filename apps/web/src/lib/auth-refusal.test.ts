/**
 * A blocked shopper's sign-in (register row 3807): the API answers ACCOUNT_SUSPENDED in English, and only after a correct
 * password. The storefront says it in its own words, in the shopper's language, without naming a reason.
 */
import { describe, expect, it } from 'vitest';
import { authRefusalText } from './auth-refusal';

const en = (a: string) => a;
const ar = (_: string, b: string) => b;
const refusal = { code: 'ACCOUNT_SUSPENDED', message: 'This account is not active' };

describe('authRefusalText: ACCOUNT_SUSPENDED', () => {
  it('says it in English and points at the store', () => {
    expect(authRefusalText(refusal, en)).toBe(
      "You can't sign in with this account. If you think this is a mistake, contact the store."
    );
  });

  it('says it in Arabic, never the API English', () => {
    expect(authRefusalText(refusal, ar)).toBe(
      'مينفعش تسجّل دخول بالحساب ده. لو شايف إن فيه غلطة، تواصل مع المتجر.'
    );
  });
});
