import { describe, it, expect } from 'vitest';
import {
  footerIconFlag,
  footerSocialKeysOf,
  phoneIdentity,
  resolveFooterContacts,
  FOOTER_CONTACT_THEME_KEYS,
  draftThemeSchema,
} from '@ebda/shared';

describe('phoneIdentity: +20, 0020, a leading 0 and spaces do not make a different number', () => {
  it.each([
    ['+20 100 123 4567', '01001234567'],
    ['0020 100 123 4567', '01001234567'],
    ['201001234567', '01001234567'],
    ['0100-123-4567', '+201001234567'],
  ])('%s = %s', (a, b) => expect(phoneIdentity(a)).toBe(phoneIdentity(b)));
  it('a landline is told from a mobile and compared the same way', () => {
    expect(phoneIdentity('+20 2 2765 4321')).toBe(phoneIdentity('0227654321'));
    expect(phoneIdentity('0227654321')).not.toBe(phoneIdentity('01001234567'));
  });
});

describe('resolveFooterContacts', () => {
  const base = { email: 'a@b.co', phone: '0100 123 4567', whatsapp: '+201001234567' };
  it('rule: WhatsApp as the icon, the same phone number hidden', () => {
    const r = resolveFooterContacts({ ...base, socialKeys: ['instagram', 'whatsapp'] });
    expect(r).toMatchObject({ email: true, phone: false, whatsappLine: false });
    expect(r.icons).toEqual(['instagram', 'whatsapp']);
  });
  it('rule: a different phone shows', () => {
    expect(
      resolveFooterContacts({ ...base, phone: '0227654321', socialKeys: ['whatsapp'] }).phone
    ).toBe(true);
  });
  it('rule: with the icon off, the WhatsApp line takes its place and no number is lost', () => {
    const r = resolveFooterContacts({
      ...base,
      socialKeys: ['whatsapp'],
      theme: { footerIconWhatsapp: false },
    });
    expect(r).toMatchObject({ whatsappLine: true, phone: false });
    expect(r.icons).toEqual([]);
  });
  it('merchant wins in both directions', () => {
    const on = resolveFooterContacts({
      ...base,
      socialKeys: ['whatsapp'],
      theme: { footerShowPhone: true, footerShowWhatsapp: true },
    });
    expect(on).toMatchObject({ phone: true, whatsappLine: true });
    const off = resolveFooterContacts({
      ...base,
      phone: '0227654321',
      socialKeys: ['whatsapp'],
      theme: { footerShowPhone: false, footerShowEmail: false },
    });
    expect(off).toMatchObject({ phone: false, email: false });
  });
  it('a store with no WhatsApp keeps phone and email', () => {
    expect(
      resolveFooterContacts({ email: 'a@b.co', phone: '0227654321', socialKeys: [] })
    ).toMatchObject({ email: true, phone: true, whatsappLine: false });
  });
});

describe('footer switches in the draft theme', () => {
  it('every flag is an editable boolean, nothing else', () => {
    for (const k of FOOTER_CONTACT_THEME_KEYS)
      expect(draftThemeSchema.safeParse({ [k]: false }).success).toBe(true);
    expect(draftThemeSchema.safeParse({ footerShowPhone: 'yes' }).success).toBe(false);
  });
  it('icon keys follow the shop links, whatsapp from the contact number', () => {
    expect(footerSocialKeysOf({ instagram: 'https://i.co', facebook: ' ' }, '0100')).toEqual([
      'instagram',
      'whatsapp',
    ]);
    expect(footerIconFlag('instagram')).toBe('footerIconInstagram');
  });
});
