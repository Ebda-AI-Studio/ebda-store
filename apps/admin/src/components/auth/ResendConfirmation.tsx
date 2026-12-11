'use client';

/** The "Send a new link" button with its feedback. The page owns the state, so the rest after "Sent" outlives a retry. */
import { EMAIL_CONFIRM_LINK_TIME } from '@ebda/shared';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import type { useResendConfirmation } from './useResendConfirmation';

export function ResendConfirmation({
  resend: { outcome, send, disabled },
  submitsForm = false,
}: {
  resend: ReturnType<typeof useResendConfirmation>;
  /** The main button of its own form, whose onSubmit sends (the browser checks the address first). */
  submitsForm?: boolean;
}) {
  const t = useT('onboarding.verify');
  return (
    <div className="space-y-2">
      <Button
        type={submitsForm ? 'submit' : 'button'}
        variant={submitsForm ? 'default' : 'outline'}
        className="w-full"
        disabled={disabled}
        onClick={submitsForm ? undefined : send}
      >
        {outcome === 'sending' ? t('resending') : t('resend')}
      </Button>
      {outcome === 'sent' && (
        <p role="status" className="text-sm text-foreground">
          {t('resent', EMAIL_CONFIRM_LINK_TIME)}
        </p>
      )}
      {(outcome === 'rateLimited' || outcome === 'failed') && (
        <p role="alert" className="text-sm text-destructive-ink">
          {t(outcome === 'rateLimited' ? 'resendLimited' : 'generic')}
        </p>
      )}
    </div>
  );
}
