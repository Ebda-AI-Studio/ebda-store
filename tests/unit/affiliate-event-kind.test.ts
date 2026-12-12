import { describe, expect, it } from 'vitest';
import { affiliateReferralEventKind } from '@api/lib/affiliate-event-kind';

// AFFILIATE-BASE-1 follow-up: a credited commission used to be logged as 'referral.clicked' (the status fell through).
describe('affiliate timeline event kind', () => {
  it('a paid commission and its reversal have their own kinds, never "referral.clicked"', () => {
    expect(affiliateReferralEventKind('commission_paid')).toBe('commission.credited');
    expect(affiliateReferralEventKind('refunded')).toBe('commission.reversed');
  });
  it('converted and click-only referrals keep their kinds', () => {
    expect(affiliateReferralEventKind('converted')).toBe('referral.converted');
    expect(affiliateReferralEventKind('clicked')).toBe('referral.clicked');
    expect(affiliateReferralEventKind('anything-else')).toBe('referral.clicked');
  });
});
