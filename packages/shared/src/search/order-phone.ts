import { phoneVariants } from '../region';
import { digitsOnly } from './phone-search';

/**
 * The spellings an ORDER may hold a phone under, when what an admin typed in the order search is one COMPLETE phone number
 * (10+ digits, any form: +20 / 0020 / 010 / spaces / dashes / Arabic-Indic digits). Empty for anything else (a name, an
 * order number, a part of a number: those keep going through the customer lookup).
 *
 * An order keeps its own copy of the buyer's phone (`shipping_address.phone`, written in the stored form of
 * `normalizePhoneForStorage`), whoever placed it. The open-order limit counts by it through `phoneVariants`; the search
 * reads the same variants, so a registered shopper whose profile has no phone, or another one, is found by the number on
 * the order.
 */
export function orderPhoneSearchVariants(term: string | null | undefined): string[] {
  const raw = (term ?? '').trim();
  if (!raw || !/^[+\s\-().\d٠-٩۰-۹]+$/.test(raw)) return [];
  if (digitsOnly(raw).length < 10) return [];
  return phoneVariants(raw);
}
