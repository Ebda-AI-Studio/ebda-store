import { describe, expect, it } from 'vitest';
import { phoneVariants } from '@api/lib/coupon-per-customer-limit';

describe('phoneVariants (coupon per-customer limit lookup)', () => {
  it('a foreign number is also matched under its legacy 00 spelling (checkout stores the + form since PR 849)', () => {
    expect(phoneVariants('0044 20 7946 0958').sort()).toEqual([
      '+442079460958',
      '00442079460958',
      '442079460958',
    ]);
  });
  it('an Egyptian number keeps its three spellings and gains no 00 one', () => {
    expect(phoneVariants('01012345678').sort()).toEqual([
      '+201012345678',
      '01012345678',
      '201012345678',
    ]);
  });
});
