'use client';

import { useState } from 'react';
import { Button, Input } from '@ebda/ui';
import { api } from '../lib/api';
import { useStore, useStoreUrl } from '../contexts/StoreContext';
import Link from './StoreLink';
import { useLanguage } from '../contexts/LanguageContext';

/** sessionStorage key register uses to hand the address to check-email. */
export const PENDING_VERIFICATION_EMAIL_KEY = 'ebda:pending-verification-email';

/**
 * QA P2-8 / D4: asks the API to send the verification link again (`POST /auth/resend-verification`).
 * The API always answers the same way for known and unknown addresses (enumeration defence), so the
 * confirmation copy never claims an account exists. When the page does not know the address
 * (check-email opened in a fresh tab) it asks for it instead of posting an empty body.
 */
export default function ResendVerification({
  email: knownEmail,
  signInLink = true,
}: {
  email: string;
  /** Off on the sign-in page itself, where the form is already the way in. */
  signInLink?: boolean;
}) {
  const { t } = useLanguage();
  const { store } = useStore();
  const storeUrl = useStoreUrl();
  const [typed, setTyped] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'failed'>('idle');
  const email = (knownEmail || typed).trim();

  const resend = async () => {
    if (!email) return;
    setState('busy');
    const res = await api.post('/auth/resend-verification', { email, storeId: store?.id });
    setState(res.success ? 'sent' : 'failed');
  };

  return (
    <div className="space-y-3">
      {!knownEmail && (
        <Input
          label={t('Email address', 'البريد الإلكتروني')}
          type="email"
          autoComplete="email"
          value={typed}
          onChange={e => setTyped(e.target.value)}
        />
      )}
      <Button
        type="button"
        variant="outline"
        className="w-full"
        isLoading={state === 'busy'}
        disabled={!email}
        onClick={resend}
      >
        {t('Resend the verification link', 'ابعتلي رابط التأكيد تاني')}
      </Button>
      {/* ONE neutral line for every account state: the API answers unknown / unverified / verified identically. */}
      {state === 'sent' && (
        <div className="space-y-3">
          <p role="status" className="text-sm text-muted-foreground">
            {t(
              "If this email needs verifying, we've sent a new link. Already verified? Just sign in.",
              'لو الإيميل ده محتاج تأكيد، بعتنالك رابط جديد. لو اتأكد قبل كده، سجّل دخولك على طول.'
            )}
          </p>
          {signInLink && (
            <Link
              href={storeUrl('/auth/login')}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-6 py-3 font-medium text-primary-foreground transition hover:bg-primary/90"
            >
              {t('Sign in', 'تسجيل الدخول')}
            </Link>
          )}
        </div>
      )}
      {state === 'failed' && (
        <p role="alert" className="text-sm text-destructive-ink">
          {t(
            'We could not send the link right now. Wait a minute and try again.',
            'مقدرناش نبعت الرابط دلوقتي. استنى دقيقة وجرّب تاني.'
          )}
        </p>
      )}
    </div>
  );
}
