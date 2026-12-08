'use client';

import { useEffect, useState } from 'react';
import { apiPost } from '../../lib/api';

/** How long the button rests after "Sent", so that a second tap does not send a second mail. */
const RESEND_REST_MS = 60_000;

type Outcome = 'idle' | 'sending' | 'sent' | 'rateLimited' | 'failed';

/**
 * "Send a new confirmation link", for every page that offers it. The outcome belongs to the address it was sent to: another
 * address starts fresh. The server answers the same for every address.
 */
export function useResendConfirmation(email: string) {
  const address = email.trim();
  const [last, setLast] = useState<{ address: string; outcome: Outcome; resting: boolean }>({
    address: '',
    outcome: 'idle',
    resting: false,
  });

  useEffect(() => {
    if (!last.resting) return;
    const timer = setTimeout(() => setLast(l => ({ ...l, resting: false })), RESEND_REST_MS);
    return () => clearTimeout(timer);
  }, [last.address, last.resting]);

  async function send() {
    if (!address) return;
    setLast({ address, outcome: 'sending', resting: false });
    const { error } = await apiPost('/api/v1/auth/merchant/resend-verification', {
      email: address,
    });
    const outcome = !error ? 'sent' : error.status === 429 ? 'rateLimited' : 'failed';
    // a late answer for an earlier address says nothing about the one asked for since
    setLast(l => (l.address === address ? { address, outcome, resting: !error } : l));
  }

  const mine = last.address === address;
  const outcome = mine ? last.outcome : 'idle';
  return {
    outcome,
    send,
    disabled: !address || outcome === 'sending' || (mine && last.resting),
  };
}
