/** Row 4278: a duplicate code and a bad link are refused by name, in Arabic and English. */
import { describe, expect, it } from 'vitest';
import { resolveErrorMessage } from '../error-messages';
import { linkRefusal } from '../link-refusal';

const read = (code: string, serverMessage: string, locale: 'ar' | 'en' = 'ar') =>
  resolveErrorMessage({ code, status: 409, serverMessage, locale });
const badLink =
  'Link must be a relative path or use http(s)/mailto/tel — javascript: is not allowed';

describe('a refusal names what is wrong', () => {
  it('quotes the duplicate coupon code', () => {
    const english = 'A coupon with the code "SALE10" already exists';
    expect(read('DUPLICATE_CODE', english)).toContain('«SALE10»');
    expect(read('DUPLICATE_CODE', english, 'en')).toBe(english);
  });

  it('says what clashes for the other duplicates', () => {
    expect(read('TAG_EXISTS', 'A tag with this name already exists')).toContain('وسم');
    expect(read('SLUG_TAKEN', 'A blog post with that slug already exists')).toContain('مقالة');
    expect(read('ALREADY_EXISTS', 'Store with this domain already exists')).toContain('الدومين');
  });

  it('names the refused links', () => {
    const details = {
      'social.facebook': [badLink],
      'social.instagram': ['Invalid url'],
      messageAr: 'x',
    };
    expect(linkRefusal(details, 'ar')).toContain('فيسبوك، إنستجرام');
    expect(linkRefusal(details, 'en')).toContain('The Facebook, Instagram link');
  });

  it('does not call a slide link the announcement bar', () => {
    expect(linkRefusal({ link: [badLink] }, 'en')).toContain('announcement bar');
    expect(linkRefusal({ 'hero.slides.0.link': [badLink] }, 'en')).toBeNull();
  });

  it('names the field of a database duplicate in Arabic', () => {
    const one = 'That SKU is already used by another record. Choose a different one.';
    const two = 'That URL slug + code is already used by another record. Choose a different one.';
    const none = 'One of the values you entered is already in use. Choose a different one.';
    expect(read('DUPLICATE_VALUE', one)).toContain('(SKU)');
    expect(read('DUPLICATE_VALUE', one)).toContain('كود المنتج');
    expect(read('DUPLICATE_VALUE', two)).toContain('الرابط والكود');
    expect(read('DUPLICATE_VALUE', none)).toContain('قيمة');
    expect(read('DUPLICATE_VALUE', one, 'en')).toBe(one);
  });

  it('keeps the general sentence when something else is wrong too', () => {
    expect(linkRefusal({ facebook: ['Invalid url'], name: ['Required'] }, 'en')).toBeNull();
    expect(linkRefusal({ facebook: ['String must contain at most 500'] }, 'en')).toBeNull();
    expect(linkRefusal({ messageAr: 'x' }, 'ar')).toBeNull();
  });
});
