'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ArrowStart } from '../ArrowStart';
import { useT } from '@/i18n/useT';
import type { StoreBranding } from './buildStoreAdminNav';

interface SidebarHeaderProps {
  mode: 'super_admin' | 'store_admin';
  storeBranding?: StoreBranding;
  isStoreAdminWithBranding: boolean;
  /** Authenticated user role. A super_admin viewing a store gets one neutral row back to the platform store list;
   *  the role itself lives in the account menu (footer), never as a card here. */
  userRole?: 'super_admin' | 'store_admin' | 'staff' | 'customer';
}

/**
 * Sidebar header (brief B3.2): ONE 56px row (logo or initial tile 32px + name 16px/600, truncates). No role card,
 * flat surfaces. The super-admin variant keeps a single 32px neutral "all stores" row under it.
 */
export function SidebarHeader({
  mode,
  storeBranding,
  isStoreAdminWithBranding,
  userRole,
}: SidebarHeaderProps) {
  const t = useT('components.adminLayout');
  const tb = useT('components.brand');
  const isAr = useLocale() === 'ar';

  const isSuperAdminViewingStore = userRole === 'super_admin' && mode === 'store_admin';
  const storeName = storeBranding
    ? ((isAr ? storeBranding.nameAr : undefined) ?? storeBranding.name)
    : '';

  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border/50 pe-14 ps-4 lg:pe-4">
        {isStoreAdminWithBranding && storeBranding ? (
          <>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
              {storeBranding.logo ? (
                <Image
                  src={storeBranding.logo}
                  alt=""
                  width={32}
                  height={32}
                  className="h-8 w-8 object-contain"
                />
              ) : (
                <span aria-hidden="true" className="text-sm font-semibold text-muted-ink">
                  {Array.from(storeName)[0]}
                </span>
              )}
            </div>
            <span className="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
              {storeName}
            </span>
          </>
        ) : (
          <>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary">
              <Image
                src="/logo-white.svg"
                alt={tb('brandAlt')}
                width={12}
                height={22}
                unoptimized
              />
            </div>
            <span className="min-w-0 flex-1 truncate text-base font-semibold">
              <span className="text-primary-ink">{tb('brandAlt')}</span>
              {mode === 'super_admin' && (
                <span className="text-foreground"> {t('forcePlatformBrand')}</span>
              )}
            </span>
          </>
        )}
      </div>

      {isSuperAdminViewingStore && (
        <div className="shrink-0 px-3 pt-2">
          <Link
            href="/stores"
            data-ui="row"
            className="flex h-11 w-full items-center gap-2 rounded-md bg-muted px-3 text-sm text-muted-ink transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <ArrowStart className="h-4 w-4" />
            {t('allStores')}
          </Link>
        </div>
      )}
    </>
  );
}
