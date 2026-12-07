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

describe('dropStrayPointer: an unrelated plans / terms sentence does not open an answer (live: an order total, a password refusal)', () => {
  const PLANS = 'See the Plans page for the details.';
  const TERMS = 'شوف التفاصيل في صفحة الشروط والسياسات.';
  it('removes the pointer the claim rail left in front of a real answer', () => {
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
  it('keeps it when the merchant asked about plans, prices or terms, and when it is all there is', () => {
    const asked = [{ kind: 'text', text: `${PLANS} More.` }];
    expect(dropStrayPointer(asked, 'what does the pro plan cost')).toEqual(asked);
    expect(dropStrayPointer(asked, 'ايه شروط الاسترجاع')).toEqual(asked);
    const only = [{ kind: 'text', text: PLANS }];
    expect(dropStrayPointer(only, 'order total')).toEqual(only);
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
