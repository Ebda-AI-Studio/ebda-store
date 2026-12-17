import { describe, expect, it } from 'vitest';
import { localizedReason } from '../reason-text';

describe('billing reasons stored in English are shown as what they mean', () => {
  it('"rejected by owner" is OUR team decision (the route is super_admin only), never the merchant', () => {
    expect(localizedReason('rejected by owner', 'ar', 'receipt')).toBe(
      'فريق Ebda Store رفضه بعد المراجعة'
    );
    expect(localizedReason('Rejected by owner.', 'ar', 'payment')).toBe(
      'فريق Ebda Store رفضها بعد المراجعة'
    );
    expect(localizedReason('  rejected by owner ', 'en', 'receipt')).toBe(
      'The Ebda Store team rejected it after review'
    );
    for (const out of [
      localizedReason('rejected by owner', 'ar', 'receipt'),
      localizedReason('rejected by owner', 'ar', 'payment'),
    ])
      expect(out).not.toContain('صاحب المتجر');
  });
  it('"early downgrade payment" is shown in Arabic, and left as it is in English', () => {
    expect(localizedReason('early downgrade payment', 'ar', 'receipt')).toBe(
      'دفعة تخفيض الباقة قبل موعدها'
    );
    expect(localizedReason('Early downgrade payment.', 'ar', 'payment')).toBe(
      'دفعة تخفيض الباقة قبل موعدها'
    );
    expect(localizedReason('early downgrade payment', 'en', 'receipt')).toBe(
      'early downgrade payment'
    );
  });
  it('any other note typed by a person shows as typed', () => {
    expect(localizedReason('الإيصال مش واضح', 'ar', 'receipt')).toBe('الإيصال مش واضح');
    expect(localizedReason('blurry receipt', 'ar', 'receipt')).toBe('blurry receipt');
    expect(localizedReason('blurry receipt', 'en', 'payment')).toBe('blurry receipt');
  });
  it('keeps the empty value empty', () => {
    expect(localizedReason(null, 'ar', 'receipt')).toBeNull();
    expect(localizedReason('', 'ar', 'receipt')).toBe('');
  });
});

describe('the rejected-receipt notice', () => {
  it('shows the known reason as the team decision in Arabic, and a typed note as typed', async () => {
    const { noticeText } = await import('../notice');
    const { billingFixture } = await import('../fixtures');
    const t = (k: string, v?: Record<string, unknown>) => (v ? `${k}|${v.note}` : k);
    const b = (note: string) =>
      billingFixture({
        suspendAt: '2026-12-30T00:00:00.000Z',
        receiptReview: { receipt: null, rejected: { note, last: false } },
      } as never);
    const known = JSON.stringify(noticeText('receiptRejected', b('rejected by owner'), t, 'ar'));
    expect(known).toContain('فريق Ebda Store رفضه بعد المراجعة');
    expect(known).not.toContain('صاحب المتجر');
    expect(known).not.toContain('rejected by owner');
    expect(JSON.stringify(noticeText('receiptRejected', b('blurry'), t, 'ar'))).toContain('blurry');
  });
});
