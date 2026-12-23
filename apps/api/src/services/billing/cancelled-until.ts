/**
 * The day a cancelled, still-billed subscription stops. Cancelling only sets `cancelAtPeriodEnd`, so the refusals that
 * read the status (close the account, delete the store) stand until then. Null = not cancelled, or no day ahead to name.
 */
export function cancelledUntil(
  sub: {
    cancelAtPeriodEnd?: boolean | null;
    status?: string | null;
    trialEndsAt?: Date | null;
    currentPeriodEnd?: Date | null;
  } | null,
  now: Date = new Date()
): Date | null {
  // a trial ends on its trial date first, the rule billing itself uses (periodEndOf)
  const stop =
    sub?.status === 'trialing' ? (sub.trialEndsAt ?? sub.currentPeriodEnd) : sub?.currentPeriodEnd;
  const end = sub?.cancelAtPeriodEnd ? stop : null;
  return end && end > now ? end : null;
}

/** That day in Egyptian Arabic, Cairo time, with western digits. */
export const dayAr = (day: Date): string =>
  new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    timeZone: 'Africa/Cairo',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(day);
