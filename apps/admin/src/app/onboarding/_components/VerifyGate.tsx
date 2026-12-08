'use client';

import { EMAIL_CONFIRM_LINK_TIME } from '@ebda/shared';
import { useResendConfirmation } from '@/components/auth/useResendConfirmation';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';

/** Shown instead of the stepper until the account's email is verified. */
export function VerifyGate({ email, onRefresh }: { email: string; onRefresh: () => void }) {
  const t = useT('onboarding.flow.verifyGate');
  const { outcome, send, disabled } = useResendConfirmation(email);

  return (
    <div className="space-y-4 text-center">
      <h2 className="text-lg font-semibold text-foreground">{t('title')}</h2>
      <p dir="auto" className="text-sm text-muted-foreground">
        {t('body', { email })}
      </p>
      <div className="grid gap-3">
        <Button type="button" onClick={onRefresh}>
          {t('refresh')}
        </Button>
        <Button type="button" variant="outline" disabled={disabled} onClick={send}>
          {t('resend')}
        </Button>
        {(outcome === 'rateLimited' || outcome === 'failed') && (
          <p role="alert" className="text-sm text-destructive-ink">
            {t(outcome === 'rateLimited' ? 'rateLimited' : 'sendFailed')}
          </p>
        )}
        {outcome === 'sent' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('resent', EMAIL_CONFIRM_LINK_TIME)}
          </p>
        )}
      </div>
    </div>
  );
}
