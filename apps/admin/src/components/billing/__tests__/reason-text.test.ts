import { describe, expect, it } from 'vitest';
import { localizedReason } from '../reason-text';

describe('billing reasons stored in English are shown in the merchant language', () => {
  it('maps the known stored reasons on Arabic billing, whatever the case or the full stop', () => {
    expect(localizedReason('early downgrade payment', 'ar')).toBe('دفعة تخفيض الباقة قبل موعدها');
    expect(localizedReason('Early downgrade payment.', 'ar')).toBe('دفعة تخفيض الباقة قبل موعدها');
    expect(localizedReason('rejected by owner', 'ar')).toBe('رفضها صاحب المتجر');
    expect(localizedReason('  Rejected by owner ', 'ar')).toBe('رفضها صاحب المتجر');
  });
  it('leaves English as it is, and any other text (a reason the owner typed) untouched', () => {
    expect(localizedReason('rejected by owner', 'en')).toBe('rejected by owner');
    expect(localizedReason('الإيصال مش واضح', 'ar')).toBe('الإيصال مش واضح');
    expect(localizedReason('blurry receipt', 'ar')).toBe('blurry receipt');
  });
  it('keeps the empty value empty', () => {
    expect(localizedReason(null, 'ar')).toBeNull();
    expect(localizedReason('', 'ar')).toBe('');
  });
});

describe('the rejected-receipt notice', () => {
  it('shows the known stored reason in Arabic, and the typed one as typed', async () => {
    const { noticeText } = await import('../notice');
    const { billingFixture } = await import('../fixtures');
    const t = (k: string, v?: Record<string, unknown>) => (v ? `${k}|${v.note}` : k);
    const b = (note: string) =>
      billingFixture({
        suspendAt: '2026-12-30T00:00:00.000Z',
        receiptReview: { receipt: null, rejected: { note, last: false } },
      } as never);
    const known = noticeText('receiptRejected', b('rejected by owner'), t, 'ar');
    expect(JSON.stringify(known)).toContain('رفضها صاحب المتجر');
    expect(JSON.stringify(known)).not.toContain('rejected by owner');
    expect(JSON.stringify(noticeText('receiptRejected', b('blurry'), t, 'ar'))).toContain('blurry');
  });
});
