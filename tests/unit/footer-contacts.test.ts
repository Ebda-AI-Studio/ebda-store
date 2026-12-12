import { describe, it, expect } from 'vitest';
import {
  footerIconFlag,
  footerSocialKeysOf,
  resolveFooterContacts,
  FOOTER_CONTACT_THEME_KEYS,
  draftThemeSchema,
} from '@ebda/shared';

/** The same number, written in two ways, is not repeated by the WhatsApp line. */
const samePhone = (a: string, b: string) =>
  !resolveFooterContacts({ phone: a, whatsapp: b, socialKeys: ['whatsapp'] }).whatsappLine;

describe('the same number: +20, 0020, a leading 0 and spaces do not make a different number', () => {
  it.each([
    ['+20 100 123 4567', '01001234567'],
    ['0020 100 123 4567', '01001234567'],
    ['201001234567', '01001234567'],
    ['0100-123-4567', '+201001234567'],
  ])('%s = %s', (a, b) => expect(samePhone(a, b)).toBe(true));
  it('a landline is told from a mobile and compared the same way', () => {
    expect(samePhone('+20 2 2765 4321', '0227654321')).toBe(true);
    expect(samePhone('0227654321', '01001234567')).toBe(false);
  });
});

describe('resolveFooterContacts: every number printed once, WhatsApp once', () => {
  const same = { email: 'a@b.co', phone: '0100 123 4567', whatsapp: '+201001234567' };
  const other = { ...same, phone: '0227654321' };
  const wa = ['instagram', 'whatsapp'];
  // [name, input, expected phone, line, whatsapp icon shown]
  const table: Array<
    [string, Parameters<typeof resolveFooterContacts>[0], boolean, boolean, boolean]
  > = [
    ['same number: phone line + icon', { ...same, socialKeys: wa }, true, false, true],
    [
      'different numbers: phone line + line, no icon',
      { ...other, socialKeys: wa },
      true,
      true,
      false,
    ],
    ['only WhatsApp: the line', { ...same, phone: '', socialKeys: wa }, false, true, false],
    [
      'link without a usable number: the icon',
      { ...same, phone: '', whatsapp: '12', socialKeys: wa },
      false,
      false,
      true,
    ],
    [
      'same, phone off: line, no icon',
      { ...same, socialKeys: wa, theme: { footerShowPhone: false } },
      false,
      true,
      false,
    ],
    [
      'same, line on by hand: line, no icon',
      { ...same, socialKeys: wa, theme: { footerShowWhatsapp: true } },
      true,
      true,
      false,
    ],
    [
      'different, line off: the icon',
      { ...other, socialKeys: wa, theme: { footerShowWhatsapp: false } },
      true,
      false,
      true,
    ],
    [
      'different, icon on by hand: beside the line',
      { ...other, socialKeys: wa, theme: { footerIconWhatsapp: true } },
      true,
      true,
      true,
    ],
    [
      'same, icon off by hand: stays off',
      { ...same, socialKeys: wa, theme: { footerIconWhatsapp: false } },
      true,
      false,
      false,
    ],
    [
      'everything off: nothing forced on',
      {
        ...same,
        socialKeys: wa,
        theme: { footerShowPhone: false, footerShowWhatsapp: false, footerIconWhatsapp: false },
      },
      false,
      false,
      false,
    ],
  ];
  it.each(table)('%s', (_n, input, phone, line, icon) => {
    const r = resolveFooterContacts(input);
    expect(r.phone).toBe(phone);
    expect(r.whatsappLine).toBe(line);
    expect(r.icons.includes('whatsapp')).toBe(icon);
  });
  it('other social icons are untouched by the WhatsApp rule; email has its own switch', () => {
    const r = resolveFooterContacts({ ...same, socialKeys: wa, theme: { footerShowEmail: false } });
    expect(r.icons).toContain('instagram');
    expect(r.email).toBe(false);
    expect(
      resolveFooterContacts({ ...same, socialKeys: wa, theme: { footerIconInstagram: false } })
        .icons
    ).not.toContain('instagram');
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
