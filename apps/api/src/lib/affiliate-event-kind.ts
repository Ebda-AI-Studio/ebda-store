/**
 * The timeline kind of one affiliate referral row (admin "events" page). A paid commission and its refund reversal are
 * their OWN kinds: they used to fall through to 'referral.clicked', so a credited commission read as a mere click.
 */
type AffiliateReferralEventKind =
  | 'commission.credited'
  | 'commission.reversed'
  | 'referral.converted'
  | 'referral.clicked';

export function affiliateReferralEventKind(status: string): AffiliateReferralEventKind {
  switch (status) {
    case 'commission_paid':
      return 'commission.credited';
    case 'refunded':
      return 'commission.reversed';
    case 'converted':
      return 'referral.converted';
    default:
      return 'referral.clicked';
  }
}
