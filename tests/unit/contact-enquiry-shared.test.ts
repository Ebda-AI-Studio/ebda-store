import { describe, it, expect } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';
import {
  CONTACT_TOPIC_IDS,
  CONTACT_TOPIC_LABELS,
  formatPhoneDisplay,
  normalizeEmail,
  normalizePhone,
} from '../../packages/shared/src/contact-enquiry';

describe('contact enquiry contract', () => {
  it('topics are the two supports, the three BRAND services, the three company-site service lines and other, each with ar + en labels', () => {
    // 2 to buy + 2 supports + 3 services + 3 company-site lines + `products` (notify-me for the coming software) + `other`
    expect(CONTACT_TOPIC_IDS).toHaveLength(2 + 2 + BRAND.services.length + 3 + 2);
    expect(CONTACT_TOPIC_IDS).toEqual(expect.arrayContaining(['open-store', 'want-chat']));
    expect(BRAND.services).toHaveLength(3);
    // the lines are the company site's (MKT-1130-SERVICES-1 removed them from ebda.app, not from the shared enquiry API)
    expect(CONTACT_TOPIC_IDS).toEqual(expect.arrayContaining(['marketing', 'design', 'events']));
    // the core list stays exactly STUDIO-CORE-1's three
    expect(BRAND.services.map(s => s.id)).toEqual(['software', 'ai', 'training']);
    for (const t of CONTACT_TOPIC_IDS) {
      expect(CONTACT_TOPIC_LABELS[t].ar).toBeTruthy();
      expect(CONTACT_TOPIC_LABELS[t].en).toBeTruthy();
    }
  });
  it.each([
    ['01012345678', '+201012345678'],
    ['+20 101 234 5678', '+201012345678'],
    ['0020-101-2345678', '+201012345678'],
    ['٠١٢٢٣٣٤٤٥٥٦', '+201223344556'],
    ['+971501234567', '+971501234567'],
  ])('normalises %s', (raw, out) => expect(normalizePhone(raw)).toBe(out));
  it.each(['0123', '01312345678', 'abc', '+0123456789', ''])('rejects phone %s', raw =>
    expect(normalizePhone(raw)).toBeNull()
  );
  it('formats phones like whatsappDisplay()', () => {
    expect(formatPhoneDisplay('+201012345678')).toBe('+20 101 234 5678');
  });
  it('normalises and rejects emails', () => {
    expect(normalizeEmail(' A@B.com ')).toBe('a@b.com');
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('a b@c.com')).toBeNull();
  });
});
