'use client';

import Link from 'next/link';
import { useT } from '@/i18n/useT';
import { Alert } from './Alert';

/**
 * "Orders are not mailed until the owner confirms the address", for the super admin who just made the shop and on that shop's
 * dashboard. The way to confirm is a new password, not "send a new link": an owner made by us never chose a password, and the
 * confirmation link asks for the one chosen at sign-up.
 */
export function OwnerUnconfirmedNotice({
  email,
  className,
}: {
  email: string;
  className?: string;
}) {
  const t = useT('stores.ownerUnconfirmed');
  return (
    <Alert variant="warning" title={t('title')} className={className}>
      <p className="mt-1 text-sm [overflow-wrap:anywhere]">{t('body', { email })}</p>
      <Link
        href="/forgot-password"
        className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
      >
        {t('action')}
      </Link>
    </Alert>
  );
}

/** On the shop's dashboard: only while the mail is on and the address is known to be unconfirmed. */
export function StoreOwnerUnconfirmedNotice({
  store,
}: {
  store: {
    settings?: Record<string, unknown> | null;
    owner?: { email: string; emailVerified?: boolean } | null;
  };
}) {
  if (store.settings?.emailMeNewOrders !== true || store.owner?.emailVerified !== false)
    return null;
  return <OwnerUnconfirmedNotice email={store.owner.email} className="mb-6" />;
}
