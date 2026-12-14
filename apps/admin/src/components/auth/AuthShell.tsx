'use client';

import type { ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { legalPolicyUrl } from '@ebda/shared';
import { useT } from '@/i18n/useT';
import AdminLanguageSwitcher from '@/components/AdminLanguageSwitcher';
import { DocumentTitle } from '@/components/DocumentTitle';
import { SignInBrand } from '@/components/SignInBrand';
import { usePinnedLightTheme } from '@/lib/use-pinned-light-theme';
import { NileSidePanel } from '../../app/login/_components/NileSidePanel';

const STEP_KEYS = ['store', 'product', 'payment'] as const;

/**
 * "Need help?" opens the help article on sign-in problems (forgotten password, expired link, no email, lockout),
 * which ends with our email address as text. A mailto link opened a mail program, or nothing, for someone locked out.
 */
function signInHelpUrl(locale: 'ar' | 'en'): string {
  return `https://help.ebda.app/${locale === 'en' ? 'en/' : ''}account-security/`;
}

/**
 * One shell for sign-in, sign-up, forgot and reset (UIUX F3 / brief B1.1; spec in ebda-foundation design/components.md).
 * >= 1024px two columns 50 / 50 (cream form column + the night panel); below it the form column alone, gutter 16, content 24 from the top.
 * Form column, top to bottom, identical on every page: top row (lockup + language switcher), title, one subtitle, the form with no card,
 * one switch line, the footer row pinned to the bottom. `PublicShell` stays for onboarding and the gate pages.
 * The shell is exactly as tall as the viewport minus the docked cookie bar (`#ebda-consent`, fixed to the bottom edge, which publishes its
 * height as `--ebda-consent-h` while it shows, 0 once answered), and the form column scrolls INSIDE that area. So the bar sits on real space
 * the layout gave it: it never overlays the consent line, the submit button or the footer links, at rest or at any scroll position, and it
 * is still a visible, answerable choice (nothing hidden or auto-dismissed).
 */
export function AuthShell({
  title,
  subtitle,
  switchLine,
  panel = 'welcome',
  product = 'store',
  docTitle,
  children,
}: {
  title: string;
  subtitle?: string;
  /** The one switch line under the form (14 px), e.g. "Have an account? Sign in". */
  switchLine?: ReactNode;
  /** Night panel content: the welcome lines (sign-in, forgot, reset) or the three sign-up steps. */
  panel?: 'welcome' | 'steps';
  /** Which product sent the person here; `null` until known. Chat gets its own panel lines. */
  product?: 'store' | 'chat' | null;
  docTitle?: string;
  children: ReactNode;
}) {
  usePinnedLightTheme();
  const tl = useT('auth.login');
  const ts = useT('onboarding.signup.steps');
  const tf = useT('onboarding.shell');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';

  const panelTitle = product === 'chat' ? tl('brandTitleChat') : tl('brandTitle');
  const panelBody = product === 'chat' ? tl('brandSubtitleChat') : tl('brandSubtitle');

  return (
    <main
      id="admin-main-content"
      tabIndex={-1}
      data-testid="auth-shell"
      className="type-fixed flex h-[calc(100dvh-var(--ebda-consent-h,0px))] flex-col overflow-hidden bg-background outline-none lg:flex-row"
    >
      <DocumentTitle title={docTitle ?? title} />
      <div
        data-testid="auth-form-column"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-6 lg:px-8 lg:py-8"
      >
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col">
          <header className="flex h-10 items-center justify-between gap-4">
            <SignInBrand product={product} />
            <AdminLanguageSwitcher />
          </header>
          <div data-testid="auth-form-body" className="flex flex-1 flex-col py-8 lg:justify-center">
            <h1 className="text-3xl font-semibold leading-[44px] text-foreground">{title}</h1>
            {subtitle && (
              <p className="mt-2 text-pretty text-base text-muted-foreground">{subtitle}</p>
            )}
            <div className="mt-6">{children}</div>
            {switchLine && (
              <p className="mt-6 flex min-h-11 flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
                {switchLine}
              </p>
            )}
          </div>
          <footer>
            <nav
              aria-label={tl('legalNavLabel')}
              className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground"
            >
              <a
                className="inline-flex min-h-11 items-center hover:text-foreground"
                href={legalPolicyUrl('terms', locale)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tf('terms')}
              </a>
              <span aria-hidden="true">·</span>
              <a
                className="inline-flex min-h-11 items-center hover:text-foreground"
                href={legalPolicyUrl('privacy', locale)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tf('privacy')}
              </a>
              <span aria-hidden="true">·</span>
              <a
                className="inline-flex min-h-11 items-center hover:text-foreground"
                href={signInHelpUrl(locale)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tf('support')}
              </a>
            </nav>
          </footer>
        </div>
      </div>

      <NileSidePanel>
        {panel === 'steps' ? (
          <ol className="space-y-6">
            {STEP_KEYS.map((key, i) => (
              <li key={key} className="flex gap-3">
                <span aria-hidden="true" className="text-sm font-medium tabular-nums text-primary">
                  {i + 1}
                </span>
                <div>
                  <p className="text-base font-semibold">{ts(`${key}.title`)}</p>
                  <p className="mt-1 text-pretty text-sm text-[color-mix(in_srgb,var(--ebda-cream)_70%,transparent)]">
                    {ts(`${key}.body`)}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        ) : product === null ? null : (
          <>
            <p className="text-2xl font-semibold">{panelTitle}</p>
            <p className="mt-2 text-base text-[color-mix(in_srgb,var(--ebda-cream)_70%,transparent)]">
              {panelBody}
            </p>
          </>
        )}
      </NileSidePanel>
    </main>
  );
}
