import { describe, expect, it } from 'vitest';
import { journalSourceKey, knownMemo, memoForLocale } from './journal-memo';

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
    expect(memoForLocale({ memo: 'Order refund applied', memoAr: 'refund applied' }, 'ar', t)).toBe(
      'memoKnown.refundApplied|{}'
    );
    expect(memoForLocale({ memo: 'Expense — EXP-7', memoAr: null }, 'ar', t)).toBe(
      'memoKnown.expense|{"ref":"EXP-7"}'
    );
  });
  it('a merchant-typed memo is data: shown as stored', () => {
    expect(memoForLocale({ memo: 'Rent for Nov', memoAr: null }, 'ar', t)).toBe('Rent for Nov');
    expect(knownMemo('Rent for Nov')).toBeNull();
  });
  it('maps every journal source and refuses an unknown one', () => {
    expect(journalSourceKey('period_close')).toBe('sourceLabel.period_close');
    expect(journalSourceKey('made_up')).toBeNull();
  });
});
