import { z } from 'zod/v3';
import { toAsciiDigits } from '../ascii-digits';
import { normalizePhoneForStorage } from '../region';

/**
 * The ONE phone rule for every user-typed phone field (admin profile/staff/suppliers/locations, storefront
 * checkout/addresses/wholesale/affiliate): NORMALISE first, then validate the normalised value.
 *
 * Normalising: Eastern Arabic / Persian digits to Latin (the shared `toAsciiDigits`), bidi and zero-width marks and the
 * separators (spaces, dashes, dots, brackets) dropped, a leading `00` turned into `+`, ONE leading `+` kept. Everything
 * after the number (`ext 2`, `x2`, `داخلي ٢`, a pasted note) is cut and NOT stored. The result is `+?` and digits only,
 * the form every consumer already reads (order storage `normalizePhoneForStorage`, SMS consent key, wa.me, couriers).
 * No country is forced: an Egyptian mobile (01[0125]XXXXXXXX / +201...) passes, and so does any other plausible number.
 * Plausible = 7-15 digits. An e-mail, a name or a stray letter is NOT a phone (G12).
 */

// LRM/RLM, ALM, embeddings/overrides, isolates, zero-width space/joiners, word joiner, BOM.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\u061C\uFEFF]/g;
const PHONE_PREFIX = /^\++[\d\s\-().]*/;
const DIGIT_PREFIX = /^[\d\s\-().]+/;
const PHONE_BODY = /^\+?[0-9]{7,15}$/;
/** A BUSINESS line (supplier, store contact, branch): also short hotline / service numbers (Egypt 4-5 digit 15xx / 16xxx / 19xxx). */
const PHONE_BODY_BUSINESS = /^\+?[0-9]{4,15}$/;
/** Longest raw text accepted before normalising (a number with a pasted note stays well under this). */
const RAW_MAX = 120;

/** True for '' / whitespace / invisible marks only. */
export function isBlankPhone(raw: unknown): boolean {
  return typeof raw !== 'string' || toAsciiDigits(raw).replace(INVISIBLE, '').trim() === '';
}

/**
 * The phone as typed to its stored form (`+?` + digits), or '' when no number can be read from it. Never throws.
 * `0100 123 4567 ext 2` -> `01001234567`; `0020100...` -> `+20100...`; `٠١٠٠...` -> `0100...`.
 */
export function normalizePhone(raw: string): string {
  // Leading brackets/separators are dropped first, so "(+20) 100 ..." and "(0020) 100 ..." read like "+20 ..." / "0020 ...".
  const s = toAsciiDigits(String(raw))
    .replace(INVISIBLE, '')
    .trim()
    .replace(/^[\s\-().]+/, '');
  const run = (PHONE_PREFIX.exec(s) ?? DIGIT_PREFIX.exec(s))?.[0] ?? '';
  const digits = run.replace(/\D/g, '');
  if (!digits) return '';
  const out = run.startsWith('+')
    ? `+${digits}`
    : digits.startsWith('00')
      ? `+${digits.slice(2)}`
      : digits;
  // "+20 (0) 100 ..." / "+20 0100 ...": the trunk 0 after the Egypt code is not part of the number (no Egyptian number starts +200).
  return out.replace(/^\+200/, '+20');
}

/** Plausible after normalising: an optional `+` and 7-15 digits. */
export function isPlausiblePhone(raw: string): boolean {
  // the SAME length cap the schemas apply before normalising, so client and server agree
  if (String(raw).length > RAW_MAX) return false;
  return PHONE_BODY.test(normalizePhone(raw));
}

/**
 * Edit paths: the stored value (an old record) is invalid under today's rule and the client sent it back UNCHANGED. That
 * is not a change to the phone, so the write must not be refused for it.
 */
export function isUnchangedLegacyPhone(input: unknown, stored: unknown): boolean {
  return (
    typeof input === 'string' &&
    typeof stored === 'string' &&
    input.trim() !== '' &&
    input.trim() === stored.trim() &&
    !isPlausiblePhone(input)
  );
}

type Blank = 'required' | 'undefined' | 'null';

function build(blank: Blank, body: RegExp = PHONE_BODY) {
  return z
    .string()
    .max(RAW_MAX, 'Invalid phone number')
    .transform((raw, ctx): string | undefined | null => {
      if (isBlankPhone(raw)) {
        if (blank === 'required') {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Phone number is required' });
          return z.NEVER;
        }
        return blank === 'null' ? null : undefined;
      }
      const n = normalizePhone(raw);
      if (!body.test(n)) {
        // The raw input is NOT put in the issue: the error handler logs issues, and logs are masked (rule 32).
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid phone number' });
        return z.NEVER;
      }
      return n;
    });
}

/** A required phone: blank is a required-field error. Output is the normalised value. */
export const phoneSchema = build('required') as unknown as z.ZodEffects<
  z.ZodString,
  string,
  string
>;

/** Optional phone where blank means "not given" (output undefined, so nothing stores ''). */
export const phoneOrBlankSchema = build('undefined') as unknown as z.ZodEffects<
  z.ZodString,
  string | undefined,
  string
>;

/** Optional phone on a nullable column where blank CLEARS it (output null). */
export const phoneClearableSchema = build('null') as unknown as z.ZodEffects<
  z.ZodString,
  string | null,
  string
>;

/**
 * A phone on an edit path whose service treats `''` as "remove the number" (the customer profile): blank is sent on as `''`
 * (so the number is cleared and the consent tied to it is revoked), anything else is normalised and must be plausible.
 */
export const phoneBlankClearsSchema = z
  .string()
  .max(RAW_MAX, 'Invalid phone number')
  .transform((raw, ctx): string => {
    if (isBlankPhone(raw)) return '';
    const n = normalizePhone(raw);
    if (!PHONE_BODY.test(n)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid phone number' });
      return z.NEVER;
    }
    return n;
  });

/**
 * The form two phones are COMPARED in (guest lookups): the stored form, with a leading `00` read as `+`, so a foreign number
 * typed `0044...` matches an order that stored `+44...` and an older order that stored `0044...`. Stored history is not rewritten.
 */
export function phoneMatchKey(raw: string | null | undefined): string {
  const s = normalizePhoneForStorage(String(raw ?? ''));
  return s.startsWith('00') ? `+${s.slice(2)}` : s;
}

/**
 * BUSINESS phone fields (supplier, store contact, branch, floating-widget call button): the same normaliser, but a short hotline
 * number (4+ digits) is a real phone there. Shopper fields (checkout, address book, profile) keep the 7-digit minimum.
 */
export const phoneBusinessOrBlankSchema = build(
  'undefined',
  PHONE_BODY_BUSINESS
) as unknown as z.ZodEffects<z.ZodString, string | undefined, string>;
export const phoneBusinessClearableSchema = build(
  'null',
  PHONE_BODY_BUSINESS
) as unknown as z.ZodEffects<z.ZodString, string | null, string>;

/** Plausible as a BUSINESS line (4-15 digits after normalising). */
// pq-allow(unused-export): test seam, imported by packages/shared/src/__tests__/phone-normalise.test.ts (the schemas are the production use)
export function isPlausibleBusinessPhone(raw: string): boolean {
  if (String(raw).length > RAW_MAX) return false;
  return PHONE_BODY_BUSINESS.test(normalizePhone(raw));
}
