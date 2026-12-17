'use client';

/**
 * In-app notice that a second factor is now required for staff (Rulings MFA-CUTOVER-1 + MFA-SCOPE-1). Shown to a signed-in
 * owner (`store_admin`) or staff member whose account has NO second factor (no authenticator app and no passkey, the
 * same test the API's staff gate uses). Owners are told their staff are blocked; staff are told they are. Both get a link
 * to /account/security. Read-only: no send, no write, nothing cross-tenant. Dismissible for this browser session only
 * (sessionStorage); the enrol path stays reachable from the sidebar and the link on the Orders list either way.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Alert } from '@/components/Alert';
import { buttonVariants } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { useAuth } from '@/lib/auth';
import { apiGetQuiet } from '@/lib/api';
import { accountsFetch, accountsToken } from '@/lib/accounts';
import { tokenForThisPage } from '@ebda/ui/session-watch';

const MFA_BANNER_DISMISS_KEY = 'ebda.mfaRequiredBanner.dismissed';
const SECURITY_PATH = '/account/security';

function wasDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(MFA_BANNER_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/** true = the account has a second factor; null = unknown (never show the banner on a failed lookup). */
async function hasSecondFactor(): Promise<boolean | null> {
  const me = await apiGetQuiet<{ user?: { mfaEnabled?: boolean } }>('/api/v1/auth/me');
  if (me.error || !me.data) return null;
  if (me.data.user?.mfaEnabled) return true;
  try {
    const grant = await tokenForThisPage(accountsToken);
    const res = await accountsFetch<{ passkeys: unknown[] }>('/passkeys', {
      bearer: grant.access_token,
    });
    return res.passkeys.length > 0;
  } catch {
    return null;
  }
}

export function MfaRequiredBanner() {
  const t = useT('components.mfaRequiredBanner');
  const { user } = useAuth();
  const pathname = usePathname();
  const [missing, setMissing] = useState(false);
  const [hidden, setHidden] = useState(true);
  const role = user?.role;
  const applies = role === 'store_admin' || role === 'staff';

  useEffect(() => {
    if (!applies) return;
    setHidden(wasDismissed());
    let live = true;
    void hasSecondFactor().then(has => {
      if (live) setMissing(has === false);
    });
    return () => {
      live = false;
    };
  }, [applies, user?.id]);

  if (!applies || !missing || hidden || pathname === SECURITY_PATH) return null;

  const dismiss = () => {
    try {
      window.sessionStorage.setItem(MFA_BANNER_DISMISS_KEY, '1');
    } catch {
      /* private mode: hides for this render only */
    }
    setHidden(true);
  };

  // An owner alone is not blocked by anything: one quiet line, not a card that fills the top of every page.
  // Staff ARE blocked, so they keep the full notice.
  if (role !== 'staff') {
    return (
      <div className="px-4 pt-2 lg:px-6" data-testid="mfa-required-banner" data-compact="true">
        <div className="flex flex-wrap items-center gap-x-3 rounded-lg border border-border bg-muted/40 px-3 py-1 text-sm">
          <span className="min-w-0 basis-full py-1 sm:flex-1 sm:basis-0">{t('bodyOwner')}</span>
          <Link
            href={SECURITY_PATH}
            className="inline-flex min-h-11 items-center font-semibold text-primary underline-offset-2 hover:underline"
          >
            {t('cta')}
          </Link>
          <button
            type="button"
            onClick={dismiss}
            className={buttonVariants({ variant: 'ghost', size: 'lg' })}
          >
            {t('dismiss')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 pt-4 lg:px-6" data-testid="mfa-required-banner">
      <Alert variant="warning">
        <p className="text-sm font-semibold">{t('title')}</p>
        <p className="mt-1 text-sm">{t('bodyStaff')}</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Link href={SECURITY_PATH} className={buttonVariants({ variant: 'default', size: 'lg' })}>
            {t('cta')}
          </Link>
          <button
            type="button"
            onClick={dismiss}
            className={buttonVariants({ variant: 'ghost', size: 'lg' })}
          >
            {t('dismiss')}
          </button>
        </div>
      </Alert>
    </div>
  );
}
