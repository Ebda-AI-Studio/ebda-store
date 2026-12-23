/**
 * The Customers page and its export read the same newest orders (`aggregateCustomers`). The page's notice must not
 * send the merchant to the export for the older ones, and must say the totals above the list are partial too.
 */
import { describe, it, expect } from 'vitest';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';

const notice = (messages: object): string => {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'truncatedNotice' && /sign-ups|المسجلين/.test(String(value)))
        found.push(String(value));
      walk(value);
    }
  };
  walk(messages);
  expect(found).toHaveLength(1);
  return found[0];
};

describe('the Customers page partial-list notice', () => {
  it('says the totals are partial, the export stops at the same point, and points to the search', () => {
    expect(notice(en)).toContain('totals above');
    expect(notice(en)).toContain('The export has the same limit');
    expect(notice(en)).toContain('Search by name, phone or email');
    expect(notice(en)).not.toContain('Contact Ebda Store');
    expect(notice(ar)).toContain('والتصدير بيقف عند نفس الحد');
    expect(notice(ar)).toContain('ابحث بالاسم أو الموبايل أو الإيميل');
    expect(notice(ar)).not.toContain('كلّم ابدأ ستور');
  });
});
