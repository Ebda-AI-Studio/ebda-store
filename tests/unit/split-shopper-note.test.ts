/**
 * The shopper's own checkout note is taken out of the store's internal order notes by an exact match only (never a guess), and
 * nothing internal ever lands in `customerNotes`.
 */
import { describe, expect, it } from 'vitest';
import { checkoutIntentText, splitShopperNote } from '@ebda/shared';

const LINE = 'Delivery: Today, Lunch (12:00 PM–2:00 PM)';

describe('splitShopperNote', () => {
  it.each([
    ['the whole field', 'ring twice', 'ring twice', undefined, 'ring twice'],
    ['under the delivery line', `${LINE}\nring twice`, 'ring twice', LINE, 'ring twice'],
    ['several lines', `${LINE}\na\nb`, 'a\nb', LINE, 'a\nb'],
    ['its spaces kept', `${LINE}\n  a `, '  a ', LINE, '  a '],
    ['cut once', `${LINE}\na\na`, 'a', `${LINE}\na`, 'a'],
    ['a typed delivery line', `${LINE}\nDelivery: now`, 'Delivery: now', LINE, 'Delivery: now'],
    ['not at a line break', 'please ring twice', 'ring twice', 'please ring twice', 'ring twice'],
    ['not at the end', 'a\nstaff text', 'a', 'a\nstaff text', 'a'],
    ['spaces that differ', `${LINE}\na `, 'a', `${LINE}\na `, 'a'],
    ['only the typed text sent', undefined, 'a', undefined, 'a'],
    ['a page from before the field', `${LINE}\na`, undefined, `${LINE}\na`, undefined],
    ['nothing typed', `${LINE}\n`, '', `${LINE}\n`, undefined],
    ['only spaces typed', `${LINE}\n  `, '  ', `${LINE}\n  `, undefined],
  ])('%s', (_name, notes, customerNotes, keptNotes, keptTyped) => {
    const sent = { notes, customerNotes };
    expect(splitShopperNote(sent)).toEqual({ notes: keptNotes, customerNotes: keptTyped });
    // the request fingerprint reads the same object afterwards
    expect(sent).toEqual({ notes, customerNotes });
  });
});

it('the new field does not change the fingerprint of a checkout, a changed note does', () => {
  const base = { shippingAddress: {}, paymentMethod: 'cod', notes: 'ring twice' };
  expect(checkoutIntentText({ ...base, customerNotes: 'ring twice' } as typeof base)).toBe(
    checkoutIntentText(base)
  );
  expect(checkoutIntentText({ ...base, notes: 'do not ring' })).not.toBe(checkoutIntentText(base));
});
