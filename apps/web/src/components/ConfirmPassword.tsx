'use client';

import { useState } from 'react';
import { Button, Input } from '@ebda/ui';
import { api } from '@/lib/api';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreUrl } from '../contexts/StoreContext';
import Link from './StoreLink';

/**
 * The shopper's "confirm it is you" step (PASSKEY-7, SHOPPER-PHONE-PROOF-1): shown after the API answered STEP_UP_REQUIRED. A right
 * password opens five minutes for this session; the caller then repeats what was refused. Render it OUTSIDE any other form.
 */
export default function ConfirmPassword({
  onConfirmed,
  onCancel,
  forPhone = false,
}: {
  onConfirmed: () => void;
  onCancel: () => void;
  /** The phone forms say why the password is asked. */
  forPhone?: boolean;
}) {
  const { t } = useLanguage();
  const storeUrl = useStoreUrl();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await api
      .post('/auth/passkeys/step-up', { password })
      .catch(() => ({ success: false, error: undefined }));
    setBusy(false);
    if (r.success) return onConfirmed();
    setError(
      r.error?.code === 'STEP_UP_FAILED'
        ? t('That password did not match. Try again.', 'كلمة المرور مش مظبوطة. جرّب تاني.')
        : t(
            'We could not check your password now. Wait a few minutes and try again.',
            'معرفناش نتأكد من كلمة المرور دلوقتي. استنى كام دقيقة وجرّب تاني.'
          )
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3 border-y bg-muted/40 p-4" data-confirm-password>
      <p className="text-sm text-foreground">
        {forPhone
          ? t(
              'To change or remove your phone number, type your password once.',
              'عشان تغيّر رقم موبايلك أو تشيله، اكتب كلمة المرور مرة واحدة.'
            )
          : t(
              'Type your password once to confirm it is you.',
              'اكتب كلمة المرور مرة واحدة عشان نتأكد إنه إنت.'
            )}
      </p>
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
          {error}
        </div>
      )}
      <Input
        label={t('Password', 'كلمة المرور')}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={e => setPassword(e.target.value)}
        autoFocus
        required
      />
      <div className="flex gap-3">
        <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={onCancel}>
          {t('Cancel', 'إلغاء')}
        </Button>
        <Button type="submit" className="min-h-11 flex-1" isLoading={busy} disabled={!password}>
          {t('Confirm', 'تأكيد')}
        </Button>
      </div>
      <div className="text-sm text-muted-foreground">
        <Link
          href={storeUrl('/auth/forgot-password')}
          className="inline-flex min-h-11 items-center text-foreground underline"
        >
          {t('Forgot your password? Reset it by email', 'نسيت كلمة المرور؟ غيّرها من الإيميل')}
        </Link>
        <p>
          {t(
            'If you sign in with Face ID or a passkey: sign out, sign in with it again, and make the change within 5 minutes. You will not need the password.',
            'لو بتدخل ببصمة الوجه أو بمفتاح مرور: سجّل خروج وادخل بيه تاني، واعمل التغيير خلال 5 دقايق. ساعتها مش هتحتاج كلمة المرور.'
          )}
        </p>
      </div>
    </form>
  );
}
