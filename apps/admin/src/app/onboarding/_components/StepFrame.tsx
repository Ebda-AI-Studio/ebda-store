'use client';

import type { ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { STEP_ORDER, type StepKey } from './types';

interface StepPrimary {
  /** Defaults to `onboarding.flow.next` (Continue). */
  label?: string;
  onClick?: () => void;
  /** Submit the form with this id (the button sits in the footer, outside the form). */
  formId?: string;
  disabled?: boolean;
  loading?: boolean;
}

/**
 * B2.1: the one frame every onboarding step sits in. Header: "Step n of 6", a 6-segment progress bar, the step title
 * and one subtitle line (copy from `onboarding.flow.<step>.title|subtitle`). Footer: Back (ghost, start side, hidden on
 * step 1) and the gold primary (end side); on phones the footer is fixed to the bottom, 56 px + safe area, above the cookie bar
 * while that is open (`--ebda-consent-h`). PublicShell keeps the room for it. With a third action, Back is only its arrow on
 * phones (its name stays for screen readers), so the row fits 360 px.
 */
export function StepFrame({
  step,
  primary,
  onBack,
  secondary,
  children,
}: {
  step: StepKey;
  primary: StepPrimary;
  onBack?: () => void;
  /** A quiet extra action next to the primary (e.g. "I'll add it later"). */
  secondary?: ReactNode;
  children: ReactNode;
}) {
  const t = useT('onboarding.flow');
  const index = STEP_ORDER.indexOf(step);
  const total = STEP_ORDER.length;
  const stepLabel = t('stepOf', { current: String(index + 1), total: String(total) });
  return (
    <div>
      <header className="mb-6">
        <p className="text-sm tabular-nums text-muted-foreground">{stepLabel}</p>
        <div
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={index + 1}
          aria-label={stepLabel}
          className="mt-2 flex gap-1"
        >
          {STEP_ORDER.map((key, i) => (
            <span
              key={key}
              data-segment={i < index ? 'done' : i === index ? 'current' : 'todo'}
              className={`h-1 flex-1 rounded-sm ${
                i < index ? 'bg-primary' : i === index ? 'bg-primary/50' : 'bg-muted'
              }`}
            />
          ))}
        </div>
        <h2
          tabIndex={-1}
          data-step-heading=""
          className="mt-5 text-xl font-semibold text-foreground outline-none"
        >
          {t(`${step}.title`)}
        </h2>
        <p className="mt-1 text-base text-muted-foreground">{t(`${step}.subtitle`)}</p>
      </header>
      <div className="space-y-4">{children}</div>
      <footer
        data-testid="step-footer"
        data-step-footer=""
        className="fixed inset-x-0 bottom-[var(--ebda-consent-h,0px)] z-20 box-content flex h-14 items-center justify-between gap-2 border-t border-border bg-background px-4 pb-[env(safe-area-inset-bottom)] sm:static sm:mt-8 sm:gap-3 sm:h-auto sm:border-0 sm:bg-transparent sm:px-0 sm:pb-0"
      >
        <div>
          {onBack && (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className={secondary ? 'max-sm:w-11 max-sm:px-0' : undefined}
              onClick={onBack}
            >
              <ChevronLeft
                className="h-5 w-5 rtl:-scale-x-100"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className={secondary ? 'max-sm:sr-only' : undefined}>{t('back')}</span>
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {secondary}
          <Button
            type={primary.formId ? 'submit' : 'button'}
            form={primary.formId}
            size="lg"
            className="min-w-28"
            disabled={primary.disabled}
            isLoading={primary.loading}
            onClick={primary.onClick}
          >
            {primary.label ?? t('next')}
          </Button>
        </div>
      </footer>
    </div>
  );
}
