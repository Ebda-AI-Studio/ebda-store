import { describe, expect, it } from 'vitest';
import { localizedReason } from '../reason-text';

describe('billing reasons stored in English are shown as what they mean', () => {
  it('"rejected by owner" is OUR team decision (the route is super_admin only), never the merchant', () => {
    expect(localizedReason('rejected by owner', 'ar')).toBe('فريق Ebda Store رفضه بعد المراجعة');
    expect(localizedReason('Rejected by owner.', 'ar')).toBe('فريق Ebda Store رفضه بعد المراجعة');
    expect(localizedReason('  rejected by owner ', 'en')).toBe(
      'The Ebda Store team rejected it after review'
    );
    expect(localizedReason('rejected by owner', 'ar')).not.toContain('صاحب المتجر');
  });
  it('"early downgrade payment" is shown in Arabic, and left as it is in English', () => {
    expect(localizedReason('early downgrade payment', 'ar')).toBe('دفعة تخفيض الباقة قبل موعدها');
    expect(localizedReason('Early downgrade payment.', 'ar')).toBe('دفعة تخفيض الباقة قبل موعدها');
    expect(localizedReason('early downgrade payment', 'en')).toBe('early downgrade payment');
  });
  it('any other note typed by a person shows as typed', () => {
    expect(localizedReason('الإيصال مش واضح', 'ar')).toBe('الإيصال مش واضح');
    expect(localizedReason('blurry receipt', 'ar')).toBe('blurry receipt');
    expect(localizedReason('blurry receipt', 'en')).toBe('blurry receipt');
  });
  it('keeps the empty value empty', () => {
    expect(localizedReason(null, 'ar')).toBeNull();
    expect(localizedReason('', 'ar')).toBe('');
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
