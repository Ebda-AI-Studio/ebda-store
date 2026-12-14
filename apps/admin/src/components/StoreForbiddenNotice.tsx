'use client';

import Link from 'next/link';
import { useT } from '@/i18n/useT';

/**
 * A store read the API refused with 403 (staff on an owner-only page): the existing not-permitted sentence, never
 * the store-not-found text. Used inside an <AdminLayout> by pages whose store read is owner-only.
 */
export function StoreForbiddenNotice() {
  const t = useT('stores.dashboard');
  return (
    <div className="py-12 text-center" role="alert">
      <p className="text-muted-foreground">{t('forbiddenSubtitle')}</p>
      <Link
        href="/stores"
        className="mt-2 inline-flex min-h-11 items-center text-primary-ink hover:underline"
      >
        {t('backToStores')}
      </Link>
    </div>
  );
}
