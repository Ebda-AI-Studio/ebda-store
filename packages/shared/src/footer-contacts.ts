/**
 * What the storefront footer shows of a store's contacts (one function for every template and for the editor).
 *
 * The rule, when the merchant has chosen nothing: a number is shown ONCE. WhatsApp is the icon when the
 * social icons are shown, otherwise the line; the phone line only when its number differs from the
 * WhatsApp number (compared normalised: +20, 0020, a leading 0 and spaces do not count). No number
 * disappears completely. A merchant's choice (a theme flag set to true or false) wins over the rule;
 * an absent flag means the rule.
 */
import { waMeNumber } from './whatsapp/wa-me';

/** The social icons a footer can show, in the order the footer builds them. */
export const FOOTER_SOCIAL_KEYS = [
  'instagram',
  'facebook',
  'twitter',
  'tiktok',
  'youtube',
  'snapchat',
  'whatsapp',
  'linkedin',
  'pinterest',
  'telegram',
] as const;
export type FooterSocialKey = (typeof FOOTER_SOCIAL_KEYS)[number];

/** Theme flag of one social icon: `footerIconInstagram`, `footerIconWhatsapp`, ... */
export function footerIconFlag(key: string): string {
  return `footerIcon${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

export const FOOTER_CONTACT_FLAGS = [
  'footerShowEmail',
  'footerShowPhone',
  'footerShowWhatsapp',
] as const;

/** Every theme key this feature owns (the draft theme accepts them as booleans). */
export const FOOTER_CONTACT_THEME_KEYS: readonly string[] = [
  ...FOOTER_CONTACT_FLAGS,
  ...FOOTER_SOCIAL_KEYS.map(footerIconFlag),
];

/** A phone number reduced to what identifies it: no +20 / 0020 / leading 0, no spaces or signs. */
export function phoneIdentity(phone: string | null | undefined): string {
  if (!phone) return '';
  const mobile = waMeNumber(phone);
  if (mobile) return mobile.replace(/^20/, '');
  let d = phone.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('20') && d.length >= 11) d = d.slice(2);
  return d.replace(/^0+/, '');
}

export interface FooterContactsInput {
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  /** Keys of the social icons the shop has (from `getSocialLinks`, the whatsapp one included). */
  socialKeys: readonly string[];
  theme?: Record<string, unknown> | null;
}

export interface FooterContactsResult {
  email: boolean;
  phone: boolean;
  /** The labelled WhatsApp line (needs a valid number to render, `waMeNumber`). */
  whatsappLine: boolean;
  /** Social icon keys that are shown (every key of `socialKeys` the merchant did not turn off). */
  icons: string[];
}

const flag = (theme: Record<string, unknown> | null | undefined, key: string) => {
  const v = theme?.[key];
  return typeof v === 'boolean' ? v : undefined;
};

export function resolveFooterContacts(input: FooterContactsInput): FooterContactsResult {
  const { theme } = input;
  const hasEmail = !!input.email?.trim();
  const hasPhone = !!input.phone?.trim();
  const hasWaNumber = waMeNumber(input.whatsapp) !== null;
  const icons = input.socialKeys.filter(k => flag(theme, footerIconFlag(k)) !== false);
  const iconShown = icons.includes('whatsapp');

  // WhatsApp line: the merchant's switch, else the line is the fallback when the icon is not shown.
  const whatsappLine = hasWaNumber && (flag(theme, 'footerShowWhatsapp') ?? !iconShown);

  // Phone line: the merchant's switch, else only when the WhatsApp number (shown by the icon or the line) differs.
  const waShown = iconShown || whatsappLine;
  const samePhone =
    waShown && !!input.whatsapp && phoneIdentity(input.phone) === phoneIdentity(input.whatsapp);
  const phone = hasPhone && (flag(theme, 'footerShowPhone') ?? !samePhone);

  const email = hasEmail && (flag(theme, 'footerShowEmail') ?? true);
  return { email, phone, whatsappLine, icons };
}

/** The social icon keys a shop has: a link set per platform, and `whatsapp` from its contact number or link. */
export function footerSocialKeysOf(
  socialLinks: Record<string, string | undefined> | null | undefined,
  whatsapp?: string | null
): string[] {
  const has = (k: string) => !!socialLinks?.[k]?.trim() || (k === 'whatsapp' && !!whatsapp?.trim());
  return FOOTER_SOCIAL_KEYS.filter(has);
}
