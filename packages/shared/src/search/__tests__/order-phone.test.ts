import { it, expect } from 'vitest';
import { orderPhoneSearchVariants } from '../order-phone';

const ALL = ['+201099998888', '201099998888', '01099998888'];
it.each([
  '01099998888',
  '010 9999 8888',
  '010-9999-8888',
  '+201099998888',
  '+20 10 9999 8888',
  '00201099998888',
  '٠١٠٩٩٩٩٨٨٨٨',
  '+٢٠ ١٠ ٩٩٩٩ ٨٨٨٨',
])('%j is one number: every stored spelling', typed => {
  expect([...orderPhoneSearchVariants(typed)].sort()).toEqual([...ALL].sort());
});

it.each(['', '   ', '0109999', 'Mona', 'EB-1099998888', 'a3f09b1c4e5d', '123456789'])(
  '%j is not a complete phone: no variants',
  typed => {
    expect(orderPhoneSearchVariants(typed)).toEqual([]);
  }
);
