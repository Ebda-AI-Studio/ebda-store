/**
 * The claim rail swaps a sentence it cannot back for a fixed pointer. On a question that is not about our plans the pointer is not deleted (the
 * answer would look complete with a figure missing): it becomes one sentence that says a figure could not be confirmed. A question about our
 * own plans, prices or terms keeps the pointer.
 */
import { describe, expect, it } from 'vitest';
import { dropStrayPointer } from '@api/smart-layer/tidy-segments';

const seg = (text: string) => [{ kind: 'text', text }];
const out = (text: string, q: string) =>
  (dropStrayPointer(seg(text), q)[0] as { text: string }).text;

describe('a removed figure is named, never silently deleted', () => {
  it('an order answer whose total was removed says one figure could not be confirmed', () => {
    const r = out(
      'Order ORD-1 is Confirmed. See the Plans page for the details.',
      'status and total of order ORD-1'
    );
    expect(r).toBe('Order ORD-1 is Confirmed. I could not confirm one figure, so I left it out.');
    expect(r).not.toContain('Plans page');
    const ar = out('الطلب مؤكد. شوف التفاصيل في صفحة الباقات.', 'حالة الطلب واجماليه');
    expect(ar).toContain('مقدرتش أتأكد من رقم واحد');
  });
  const aboutPlans = [
    'how much is Pro per month',
    'what does the starter plan cost',
    'الأسعار عندكم ايه',
    'الاسعار عندكم ايه',
    'el ba2a bekam',
    'ezay a3mel upgrade lel baqa',
    'ايه شروط الاسترجاع',
    'what are the fees',
  ];
  for (const q of aboutPlans)
    it(`"${q}" keeps the pointer`, () => {
      expect(out('See the Plans page for the details.', q)).toBe(
        'See the Plans page for the details.'
      );
    });
});

describe('the fixed strict sentence is never changed or dropped by our own clean-up steps', () => {
  it.each(['ar', 'en'] as const)(
    '%s: after any text, alone, and next to the plans pointer',
    async lang => {
      const { MSG } = await import('@ebda/shared/smart-layer');
      const { tidyDanglingLeadIn } = await import('@api/smart-layer/tidy-segments');
      const note = MSG.strictNote[lang];
      for (const text of [note, `تمام. شوف التفاصيل:\n\n${note}`, `Done: here.\n\n${note}`]) {
        for (const q of ['change the price of the ring to 650', 'ghayar se3r el khatem']) {
          const kept = tidyDanglingLeadIn(dropStrayPointer(seg(text), q)) as Array<{
            text: string;
          }>;
          expect(kept.map(s => s.text).join('')).toContain(note);
        }
      }
    }
  );
});
