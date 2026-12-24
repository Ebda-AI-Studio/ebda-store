'use client';

import { Fragment, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { navItemClasses } from '../ui/tokens';
import { useT } from '@/i18n/useT';
import { useFeatures } from '../../hooks/useFeatures';
import { featureForStorePath } from '../../lib/route-feature-gates';
import { navFeatureState } from '../../lib/nav-lock';
import { LockBadge } from './LockBadge';
import { useWholesalePending } from '../../hooks/useWholesalePending';

export interface HubTab {
  label: string;
  href: string;
  /**
   * When set, the tab is shown ONLY once the store's feature map has loaded
   * and this feature is on — never while loading (the features context
   * defaults to "enabled" while loading, which would flash the tab). Used for
   * tabs that must not appear at all for stores without the feature
   * (e.g. the customer wallet, OFF for every store at launch). Tabs without a
   * key keep the older "tab always renders, the page gates" behaviour.
   */
  featureKey?: string;
  /**
   * Shown only for a store that sells by gold weight: a gold-priced product exists or the gold-rate switch is on (the
   * layout reads that from GET /gold-rates). A clothes shop never sees it; the product editor still links to the page.
   */
  goldOnly?: boolean;
  /**
   * Shows a count badge on the tab. 'wholesalePending' = the wholesale applications waiting for the merchant
   * (B2B review I5); the badge renders only while the count is above 0 and the store is on the plan.
   */
  badgeKey?: 'wholesalePending';
  /** Hidden from `staff` (the owner and super_admin still see it). The page's API route enforces the same. */
  ownerOnly?: boolean;
  /** Draws a thin divider before this tab so a long strip reads as groups (audit 2.4 / M-2). */
  groupStart?: boolean;
  /** A caption next to that divider ("للمحاسب"), so the group says who it is for. Only read with `groupStart`. */
  groupLabel?: string;
}

interface Props {
  items: HubTab[];
}

/**
 * Horizontal tab bar rendered above page content when inside a multi-route hub
 * (Catalog, Sales, Stock, Finance, Marketing). Dashboard, Analytics, and
 * Settings have a single route and render no tabs.
 *
 * Active tab uses longest-prefix matching so that `/stock/inventory` correctly
 * highlights the Inventory tab over the Overview tab.
 */
export function HubTabs({ items }: Props) {
  const pathname = usePathname();
  const tr = useT('components.adminLayout');
  const params = useParams();
  const { isEnabled, isLoading: featuresLoading } = useFeatures();
  const wantsBadge = items.some(i => i.badgeKey === 'wholesalePending');
  const pending = useWholesalePending(
    params?.id as string | undefined,
    wantsBadge && !featuresLoading && isEnabled('b2b.wholesale')
  );
  const pendingCount = pending?.pendingCount ?? 0;

  // Active tab: longest href prefix that matches the current pathname.
  const active = items.reduce<string | null>((best, t) => {
    if (pathname === t.href || pathname.startsWith(t.href + '/')) {
      if (!best || t.href.length > best.length) return t.href;
    }
    return best;
  }, null);

  // A long strip must never open with the current tab clipped at an edge (audit M-2): bring it into view.
  const activeRef = useRef<HTMLAnchorElement | null>(null);
  // `nearest`: a tab already in view must not move the strip (row 3791); `scroll-padding` keeps it clear of the fade.
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    // Also after the strip grows (late tabs, lock badges, the pending count): they can push the current tab out of view.
  }, [active, items.length, featuresLoading, pendingCount]);

  return (
    <div className="border-b border-border bg-background sticky top-0 z-10">
      <nav
        className="flex items-center gap-1 overflow-x-auto px-4 py-1 text-sm [mask-image:linear-gradient(to_right,transparent,#000_12px,#000_calc(100%-12px),transparent)] [scroll-padding-inline:2rem] lg:flex-wrap lg:overflow-visible lg:[mask-image:none]"
        aria-label={tr('hubSectionsAriaLabel')}
      >
        {items.map(t => (
          <Fragment key={t.href}>
            {t.groupStart ? (
              <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
            ) : null}
            {t.groupStart && t.groupLabel ? (
              <span className="shrink-0 ps-1 pe-0.5 text-xs font-medium text-muted-foreground">
                {t.groupLabel}
              </span>
            ) : null}
            <Link
              data-ui="nav"
              ref={active === t.href ? activeRef : undefined}
              href={t.href}
              className={navItemClasses({ kind: 'tab', active: active === t.href })}
            >
              {t.label}
              {navFeatureState(
                // Tabs with their own `featureKey` are hidden outright when off (see HubTab.featureKey); the rest lock.
                t.featureKey ? null : featureForStorePath(t.href, (params?.id as string) ?? ''),
                {
                  isEnabled,
                  isLoading: featuresLoading,
                  isSuperAdmin: false,
                }
              ) === 'locked' && <LockBadge />}
              {t.badgeKey === 'wholesalePending' && pendingCount > 0 ? (
                <span
                  data-testid="wholesale-pending-badge"
                  aria-label={tr('wholesalePendingBadge', { count: pendingCount })}
                  className={
                    'ms-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold tabular-nums text-primary-foreground'
                  }
                >
                  {pendingCount > 99 ? '99+' : pendingCount}
                </span>
              ) : null}
            </Link>
          </Fragment>
        ))}
      </nav>
    </div>
  );
}
