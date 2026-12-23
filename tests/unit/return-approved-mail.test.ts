/**
 * The "return approved" mail promised "the attached instructions" and attached none (live test, 2026-12-22). A shop has no
 * setting that holds return instructions, so the mail may not speak of any.
 */
import { describe, expect, it } from 'vitest';
import { returnStatusUpdateTemplate } from '../../apps/api/src/services/email-templates/return-status-update';

const data = {
  email: 'a@example.com',
  customerName: 'Mona',
  storeName: 'Shop',
  returnNumber: 'RET-1',
  status: 'approved',
};

describe('return approved mail', () => {
  it('promises no instructions and says what to do next', () => {
    const ar = returnStatusUpdateTemplate.ar(data, 'Shop');
    const en = returnStatusUpdateTemplate.en(data, 'Shop');
    expect(ar).not.toContain('التعليمات');
    expect(en).not.toMatch(/instructions/i);
    expect(ar).toContain('كلّم المتجر عشان تتفقوا على رجوع المنتجات');
    expect(en).toContain('Please contact the store to arrange sending the items back');
    // one person to talk to: the footer names the store too, not a "support team"
    expect(ar).toContain('لو عندك أي سؤال، كلّم المتجر.');
    expect(en).toContain('If you have any questions, please contact the store.');
  });
});
