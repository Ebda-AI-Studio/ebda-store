import { describe, expect, it } from 'vitest';
import { dropStrayPointer, tidyDanglingLeadIn } from '@api/smart-layer/tidy-segments';

const t = (text: string) => ({ kind: 'text', text });

describe('tidyDanglingLeadIn: a reply never ends on a lead-in with nothing after it', () => {
  it('"اضغط هنا:" + a dropped citation + "." loses the dangling clause and keeps the steps', () => {
    const out = tidyDanglingLeadIn([
      t('افتح صفحة الشحن وعدّل الرسوم. لتفاصيل أكتر اضغط هنا: '),
      t('.'),
    ]);
    expect(out).toEqual([t('افتح صفحة الشحن وعدّل الرسوم.')]);
  });
  it('a colon followed by a link is NOT dangling and is left alone; so is a normal ending', () => {
    const link = { kind: 'cap', label: 'الشحن', appPath: '/shipping' };
    expect(tidyDanglingLeadIn([t('افتح هنا: '), link])).toEqual([t('افتح هنا: '), link]);
    expect(tidyDanglingLeadIn([t('Open Shipping and save.')])).toEqual([
      t('Open Shipping and save.'),
    ]);
  });
  it('English lead-in and a text that is only a dangling lead-in', () => {
    expect(tidyDanglingLeadIn([t('Edit the fee. See here:'), t('.')])).toEqual([
      t('Edit the fee.'),
    ]);
    expect(tidyDanglingLeadIn([t('See here:.')])).toEqual([]);
  });
});

describe('tidyDanglingLeadIn: a lead-in that ends on a dash placeholder (live: "Full guide: —")', () => {
  it('drops the empty "Full guide: —" line and keeps the answer', () => {
    expect(tidyDanglingLeadIn([t('1. Open Invoices.\n2. Press Issue.\n\nFull guide: —')])).toEqual([
      t('1. Open Invoices.\n2. Press Issue.'),
    ]);
    expect(tidyDanglingLeadIn([t('افتح الفواتير.\nالدليل الكامل: —')])).toEqual([
      t('افتح الفواتير.'),
    ]);
  });
});

describe('dropStrayPointer: an unrelated plans / terms sentence goes, and nothing about our checks is said (live: an order total, a password refusal)', () => {
  const PLANS = 'See the Plans page for the details.';
  const TERMS = 'شوف التفاصيل في صفحة الشروط والسياسات.';
  it('drops the pointer and keeps the rest; an answer that is only the pointer stays', () => {
    const only = [{ kind: 'text', text: PLANS }];
    expect(dropStrayPointer(only, 'status of order ORD-1')).toEqual(only);
    const out = dropStrayPointer(
      [{ kind: 'text', text: `${PLANS} Order ORD-1 is Confirmed.` }],
      'status and total of order ORD-1'
    );
    expect(out).toEqual([{ kind: 'text', text: 'Order ORD-1 is Confirmed.' }]);
    const ar = dropStrayPointer(
      [{ kind: 'text', text: `${TERMS} دي معلومة شخصية للعميل.` }],
      'كلمة سر عميل'
    );
    expect(ar).toEqual([{ kind: 'text', text: 'دي معلومة شخصية للعميل.' }]);
  });
  it('keeps the pointer when the merchant asked about plans, prices or terms', () => {
    const asked = [{ kind: 'text', text: `${PLANS} More.` }];
    expect(dropStrayPointer(asked, 'what does the pro plan cost')).toEqual(asked);
    expect(dropStrayPointer(asked, 'ايه شروط الاسترجاع')).toEqual(asked);
  });
  it('leaves links and cards in place', () => {
    const segs = [
      { kind: 'text', text: `${PLANS} Steps:` },
      { kind: 'cap', label: 'Coupons' },
    ];
    expect(dropStrayPointer(segs, 'coupon')).toEqual([
      { kind: 'text', text: 'Steps:' },
      { kind: 'cap', label: 'Coupons' },
    ]);
  });
});
