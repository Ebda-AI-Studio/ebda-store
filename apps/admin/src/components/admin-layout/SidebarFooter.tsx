'use client';

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { ChevronsUpDown, Crosshair, LifeBuoy, LogOut, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useFocusMode } from '@/contexts/FocusModeContext';
import { useT } from '@/i18n/useT';
import { openContactEbda } from '@/components/support/ContactEbdaDialog';

interface SidebarFooterUser {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}

interface SidebarFooterProps {
  isDark: boolean;
  onToggleTheme: () => void;
  user: SidebarFooterUser | null | undefined;
  onLogout: () => void;
  /** When provided, the menu offers focus mode and "talk to Ebda Store" (both need a store in scope). */
  storeId?: string | null;
  /** Authenticated role: shown as the muted first line of the account menu. */
  userRole?: 'super_admin' | 'store_admin' | 'staff' | 'customer';
}

const ITEM =
  'flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-start text-sm text-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';
const ICON = 'h-5 w-5 shrink-0 text-muted-foreground';

/**
 * Sidebar footer (brief B3.2): ONE 56px account row that is a menu button. The menu holds everything that used to
 * stack above it: role line, security, focus mode, theme, contact, sign out. Arrow keys / Home / End move,
 * Escape closes and returns focus to the row, Tab closes.
 */
export function SidebarFooter({
  isDark,
  onToggleTheme,
  user,
  onLogout,
  storeId,
  userRole,
}: SidebarFooterProps) {
  const t = useT('components.adminLayout');
  const { enterFocusMode, isFocused } = useFocusMode();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [initialFocus, setInitialFocus] = useState<'first' | 'last'>('first');

  const items = useCallback(
    () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []),
    []
  );

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const list = items();
    (initialFocus === 'last' ? list[list.length - 1] : list[0])?.focus();
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, initialFocus, items]);

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setInitialFocus(e.key === 'ArrowUp' ? 'last' : 'first');
      setOpen(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      list[(n + list.length) % list.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? list.length - 1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') close(true);
  };

  const run = (fn: () => void) => () => {
    close(true);
    fn();
  };

  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  const roleLine =
    userRole === 'super_admin'
      ? t('superAdmin')
      : userRole === 'staff'
        ? t('staffBadge')
        : userRole === 'store_admin'
          ? t('storeAdmin')
          : '';

  return (
    <div ref={wrap} className="relative h-14 shrink-0 border-t border-border/50">
      <div
        ref={menu}
        id={menuId}
        role="menu"
        aria-label={t('accountMenu.label')}
        aria-hidden={!open}
        data-open={open ? 'true' : 'false'}
        onKeyDown={onMenuKey}
        className={`absolute inset-x-3 bottom-full z-40 mb-2 rounded-lg border border-border bg-card p-2 shadow-md transition-[opacity,transform,visibility] duration-200 [transition-timing-function:var(--ebda-ease)] motion-reduce:transition-none ${
          open ? 'visible translate-y-0 opacity-100' : 'invisible translate-y-1 opacity-0'
        }`}
      >
        {roleLine && (
          <div role="presentation" className="px-3 py-2 text-sm text-muted-foreground">
            {roleLine}
          </div>
        )}
        <Link
          href="/account/security"
          role="menuitem"
          tabIndex={-1}
          onClick={() => close(false)}
          className={ITEM}
        >
          <ShieldCheck aria-hidden="true" strokeWidth={1.75} className={ICON} />
          {t('accountMenu.security')}
        </Link>
        {storeId && (
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isFocused}
            tabIndex={-1}
            onClick={run(() => enterFocusMode(storeId))}
            className={`${ITEM} items-start py-2`}
          >
            <Crosshair aria-hidden="true" strokeWidth={1.75} className={`${ICON} mt-0.5`} />
            <span className="min-w-0">
              <span className="block">{t('accountMenu.focus')}</span>
              <span className="block text-xs text-muted-foreground">
                {t('focusMode.focusModeHint')}
              </span>
            </span>
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={run(onToggleTheme)}
          className={ITEM}
        >
          {isDark ? (
            <Moon aria-hidden="true" strokeWidth={1.75} className={ICON} />
          ) : (
            <Sun aria-hidden="true" strokeWidth={1.75} className={ICON} />
          )}
          {isDark ? t('accountMenu.themeDark') : t('accountMenu.themeLight')}
        </button>
        {storeId && (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={run(() => openContactEbda())}
            className={ITEM}
          >
            <LifeBuoy aria-hidden="true" strokeWidth={1.75} className={ICON} />
            {t('accountMenu.contact')}
          </button>
        )}
        <div role="separator" className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={run(onLogout)}
          className={ITEM}
        >
          <LogOut aria-hidden="true" strokeWidth={1.75} className={`${ICON} rtl:-scale-x-100`} />
          {t('accountMenu.logout')}
        </button>
      </div>

      <button
        ref={trigger}
        type="button"
        data-ui="row"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          setInitialFocus('first');
          setOpen(o => !o);
        }}
        onKeyDown={onTriggerKey}
        className="flex h-full w-full items-center gap-3 px-4 text-start transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary-ink"
        >
          {user?.firstName?.[0]}
          {user?.lastName?.[0]}
        </span>
        <span className="min-w-0 flex-1">
          {/* Truncate the END of the text, never the identifying part (audit G-6): the e-mail is LTR text in an RTL
              row, so dir=ltr keeps its start visible; the name follows its own script. */}
          <span dir="auto" className="block truncate text-sm font-medium text-foreground">
            {name}
          </span>
          <span
            dir="ltr"
            title={user?.email ?? undefined}
            className="block truncate text-xs text-muted-foreground rtl:text-right"
          >
            {user?.email}
          </span>
        </span>
        <ChevronsUpDown
          aria-hidden="true"
          strokeWidth={1.75}
          className="h-4 w-4 shrink-0 text-muted-foreground"
        />
      </button>
    </div>
  );
}
