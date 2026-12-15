import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutPhoneError, optionalPhoneError, serverPhoneError } from './phoneField';

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;

describe('checkoutPhoneError (client, same shared rule as the API)', () => {
  it('accepts the way people really type a number', () => {
    for (const v of [
      '01001234567',
      '0100 123 4567',
      '+20 100 123 4567',
      '٠١٠٠١٢٣٤٥٦٧',
      '(010) 0123-4567',
      '01001234567 ext 2',
      '+1 (415) 555-2671',
    ])
      expect(checkoutPhoneError(v, en), v).toBeUndefined();
  });
  it('blank is a required error, in both languages', () => {
    expect(checkoutPhoneError('  ', en)).toBe('Phone number is required');
    expect(checkoutPhoneError('', ar)).toBe('رقم الموبايل مطلوب');
  });
  it('a hopeless value is an inline phone error, in both languages', () => {
    expect(checkoutPhoneError('12345', en)).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
    expect(checkoutPhoneError('call me', ar)).toBe('اكتب رقم موبايل صحيح (مثال: 01012345678)');
  });
});

describe('serverPhoneError (the API field error under the phone box)', () => {
  it('turns the Zod message into shopper copy, never the raw English text, in ar and en', () => {
    expect(serverPhoneError('Invalid phone number', ar)).toBe(
      'اكتب رقم موبايل صحيح (مثال: 01012345678)'
    );
    expect(serverPhoneError('Invalid phone number', en)).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
    expect(serverPhoneError('Phone number is required', ar)).toBe('رقم الموبايل مطلوب');
    expect(serverPhoneError('String must contain at most 120 character(s)', ar)).not.toMatch(
      /[a-z]/
    );
  });
});

describe('CheckoutClient wiring (the form is not mounted in tests, so the contract is read from source)', () => {
  const src = readFileSync(join(__dirname, '../CheckoutClient.tsx'), 'utf8');
  it('maps the API field path shippingAddress.phone onto the phone box and uses the shared copy for it', () => {
    expect(src).toMatch(/'shippingAddress\.phone': 'phone'/);
    expect(src).toMatch(/localField === 'phone'[\s\S]{0,80}serverPhoneError\(rawMsg, t\)/);
  });
  it('validates the box client-side with the shared rule and shows formErrors.phone under it', () => {
    expect(src).toMatch(/checkoutPhoneError\(formData\.phone, t\)/);
    expect(src).toMatch(/error=\{formErrors\.phone\}/);
    expect(src).not.toMatch(/isValidEgyptianMobile/);
  });
});

describe('checkoutPhoneError length cap', () => {
  it('refuses what the server would 400 on (more than 120 characters)', () => {
    expect(checkoutPhoneError(`01001234567 ${'x'.repeat(200)}`, en)).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
  });
  it('accepts a bracketed country code', () => {
    expect(checkoutPhoneError('(+20) 100 123 4567', en)).toBeUndefined();
    expect(checkoutPhoneError('+20 (0) 100 123 4567', en)).toBeUndefined();
  });
});

describe('optionalPhoneError and the account forms (register 732)', () => {
  it('lets an empty box stay empty and says a bad number in a full shopper sentence', () => {
    expect(optionalPhoneError('', en)).toBeUndefined();
    expect(optionalPhoneError('   ', en)).toBeUndefined();
    expect(optionalPhoneError('12', en)).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
    expect(optionalPhoneError('01012345678', en)).toBeUndefined();
  });
  it.each(['account/profile/ProfileClient.tsx', 'account/addresses/AddressesClient.tsx'])(
    '%s checks a typed number with the shared rule before it sends',
    file => {
      const form = readFileSync(join(__dirname, '../..', file), 'utf8');
      expect(form).toMatch(/optionalPhoneError\(/);
    }
  );
});
