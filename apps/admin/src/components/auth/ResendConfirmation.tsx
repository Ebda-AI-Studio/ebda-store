'use client';

/** "Send a new confirmation link" to a known address, with its own feedback. The answer is the same for every address. */
import { useState } from 'react';
import { EMAIL_CONFIRM_LINK_TTL_MINUTES, promisedTime } from '@ebda/shared';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiPost } from '../../lib/api';

export function ResendConfirmation({ email }: { email: string }) {
  const t = useT('onboarding.verify');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'rateLimited' | 'generic'>(
    'idle'
  );
  const address = email.trim();

  async function send() {
    if (!address) return;
    setState('sending');
    const { error } = await apiPost('/api/v1/auth/merchant/resend-verification', {
      email: address,
    });
    setState(error ? (error.status === 429 ? 'rateLimited' : 'generic') : 'sent');
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={state === 'sending' || !address}
        onClick={send}
      >
        {state === 'sending' ? t('resending') : t('resend')}
      </Button>
      {state === 'sent' && (
        <p role="status" className="text-sm text-foreground">
          {t('resent', promisedTime(EMAIL_CONFIRM_LINK_TTL_MINUTES))}
        </p>
      )}
      {(state === 'rateLimited' || state === 'generic') && (
        <p role="alert" className="text-sm text-destructive-ink">
          {t(state)}
        </p>
      )}
    </div>
  );
}
