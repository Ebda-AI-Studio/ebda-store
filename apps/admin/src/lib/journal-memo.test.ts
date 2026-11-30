import { describe, expect, it } from 'vitest';
import { journalSourceKey, memoForLocale } from './journal-memo';

const t = (k: string, v?: Record<string, string>) => `${k}|${JSON.stringify(v ?? {})}`;

describe('journal memo display', () => {
  it('English shows the stored memo untouched', () => {
    expect(memoForLocale({ memo: 'Order refund applied', memoAr: null }, 'en', t)).toBe(
      'Order refund applied'
    );
  });
  it('Arabic prefers a real Arabic stored memo', () => {
    expect(memoForLocale({ memo: 'Sale — Order 1', memoAr: 'بيع — طلب 1' }, 'ar', t)).toBe(
      'بيع — طلب 1'
    );
  });
  it('Arabic translates a ledger template whose stored Arabic is missing or English', () => {
    expect(
      memoForLocale(
        { memo: 'Order refund applied', memoAr: 'refund applied', source: 'order' },
        'ar',
        t
      )
    ).toBe('memoKnown.refundApplied|{}');
    expect(
      memoForLocale({ memo: 'Expense — EXP-7', memoAr: null, source: 'expense' }, 'ar', t)
    ).toBe('memoKnown.expense|{"ref":"EXP-7"}');
  });
  it('a merchant-typed memo is data: shown as stored', () => {
    expect(memoForLocale({ memo: 'Rent for Nov', memoAr: null }, 'ar', t)).toBe('Rent for Nov');
  });
  it('a manual entry whose memo equals a template shows as stored', () => {
    expect(memoForLocale({ memo: 'refund', memoAr: null, source: 'manual' }, 'ar', t)).toBe(
      'refund'
    );
    expect(
      memoForLocale({ memo: 'Reversal of rent', memoAr: null, source: 'manual' }, 'ar', t)
    ).toBe('Reversal of rent');
    expect(memoForLocale({ memo: 'refund', memoAr: null }, 'ar', t)).toBe('refund');
  });
  it('maps every journal source and refuses an unknown one', () => {
    expect(journalSourceKey('period_close')).toBe('sourceLabel.period_close');
    expect(journalSourceKey('made_up')).toBeNull();
  });
});
