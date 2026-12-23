/**
 * The two return mails, worded as the owner approved them (RETURN-MAIL-91-1222): the confirmation of a request names no
 * number of days, and a completed return says nothing about money (it is also sent for an exchange).
 */
import { describe, expect, it } from 'vitest';
import { returnConfirmationTemplate } from '@api/services/email-templates/return-confirmation';
import { returnStatusUpdateTemplate } from '@api/services/email-templates/return-status-update';

const ret = {
  email: 'm@x.test',
  customerName: 'Mona',
  storeName: 'Demo',
  returnNumber: 'R-1',
  orderNumber: 'ORD-1',
};

describe('return mails', () => {
  it.each(['return', 'exchange', 'refund'])(
    'a %s request promises an answer by mail and no number of days',
    type => {
      const en = returnConfirmationTemplate.en({ ...ret, type }, 'Demo');
      const ar = returnConfirmationTemplate.ar({ ...ret, type }, 'Demo');
      expect(en).toContain('The store will review your request and email you its decision.');
      expect(en).not.toMatch(/business day/);
      expect(ar).toContain('المتجر هيراجع طلبك ويبعتلك القرار على الإيميل.');
      expect(ar).not.toMatch(/يومين|عمل\./);
    }
  );

  it('a completed return says nothing about money', () => {
    const done = { ...ret, status: 'completed' };
    const en = returnStatusUpdateTemplate.en(done, 'Demo');
    const ar = returnStatusUpdateTemplate.ar(done, 'Demo');
    expect(en).toContain('The return on your order has been completed.');
    expect(en).not.toMatch(/refund/i);
    expect(ar).toContain('خلّصنا الإرجاع الخاص بطلبك.');
    expect(ar).not.toContain('الاسترداد');
  });
});
