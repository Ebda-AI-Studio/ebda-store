/**
 * The footer's contact lines and social icons for one store: ONE decision for every template
 * (`@ebda/shared` `resolveFooterContacts`: every number printed once, WhatsApp once, the merchant's switches win).
 */
import { resolveFooterContacts, type FooterContactsResult, type StoreTheme } from '@ebda/shared';
import type { StoreContact, StoreSocials } from '../types';
import { getSocialLinks, type SocialLinkEntry } from './icons';

interface FooterContactView extends FooterContactsResult {
  /** The social icons to draw, in the merchant's order. */
  socialLinks: SocialLinkEntry[];
}

export function resolveFooterContactView(args: {
  contact: StoreContact;
  socials: StoreSocials;
  theme?: StoreTheme | null;
  /** The phone as the footer prints it (the Arabic one on an Arabic page). */
  phone?: string;
  /** False when this footer has no place for the phone line (the shared one, with link columns set). */
  printsPhone?: boolean;
}): FooterContactView {
  const { contact, socials, theme } = args;
  const all = getSocialLinks(socials, contact, theme?.socialOrder);
  const r = resolveFooterContacts({
    email: contact.email,
    phone: args.printsPhone === false ? null : (args.phone ?? contact.phone),
    whatsapp: contact.whatsapp,
    socialKeys: all.map(s => s.key),
    theme: theme as Record<string, unknown> | null | undefined,
  });
  return { ...r, socialLinks: all.filter(s => r.icons.includes(s.key)) };
}
