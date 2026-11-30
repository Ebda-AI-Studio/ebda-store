'use client';

import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Check, Circle, Eye, EyeOff, X } from 'lucide-react';
import { useLocale } from 'next-intl';
import { cn } from '@ebda/ui/cn';
import { useT } from '@/i18n/useT';
import { Button } from '@/components/ui/Button';
import { Field, TextInput } from '@/components/ui/Field';

/** The four rows of the password policy (same rules as `isStrongPassword`, which still decides validity). */
const PASSWORD_RULES = [
  { key: 'length', test: (p: string) => p.length >= 8 },
  { key: 'case', test: (p: string) => /[A-Z]/.test(p) && /[a-z]/.test(p) },
  { key: 'number', test: (p: string) => /[0-9]/.test(p) },
  { key: 'symbol', test: (p: string) => /[^A-Za-z0-9]/.test(p) },
] as const;

type PasswordRuleKey = (typeof PASSWORD_RULES)[number]['key'];

// pq-allow(unused-export): pinned against isStrongPassword in PasswordRules.test.tsx
export function passwordRuleStates(password: string): Record<PasswordRuleKey, boolean> {
  return {
    length: PASSWORD_RULES[0].test(password),
    case: PASSWORD_RULES[1].test(password),
    number: PASSWORD_RULES[2].test(password),
    symbol: PASSWORD_RULES[3].test(password),
  };
}

/**
 * Live password rules (UIUX B1.5). Not met yet = muted circle; met = green check; never red while typing.
 * Only after a failed submit do the unmet rows turn red with an X. `aria-live="polite"`, referenced by the input's `aria-describedby`.
 */
export function PasswordRules({
  id,
  password,
  submitted,
}: {
  id: string;
  password: string;
  submitted: boolean;
}) {
  const t = useT('auth.passwordRules');
  const states = passwordRuleStates(password);
  return (
    <ul id={id} aria-live="polite" aria-label={t('label')} className="mt-2 space-y-2 text-sm">
      {PASSWORD_RULES.map(({ key }) => {
        const met = states[key];
        const failed = submitted && !met;
        const Icon = met ? Check : failed ? X : Circle;
        return (
          <li
            key={key}
            data-rule={key}
            data-state={met ? 'met' : failed ? 'failed' : 'pending'}
            className={cn(
              'flex items-center gap-2 transition-colors duration-150 motion-reduce:transition-none',
              met ? 'text-success-ink' : failed ? 'text-destructive-ink' : 'text-muted-foreground'
            )}
          >
            <Icon aria-hidden="true" strokeWidth={1.75} className="h-4 w-4 shrink-0" />
            <span>{t(key)}</span>
            <span className="sr-only">{met ? t('met') : t('unmet')}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A password field with the show / hide button inside its logical end (UIUX B1.5): right in English, left in Arabic.
 * Only the input is forced LTR (a password is Latin, symbols must not reorder); the wrapper follows the page direction.
 */
export const PasswordField = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
    label: ReactNode;
    error?: ReactNode;
    id: string;
  }
>(({ label, error, id, className, ...rest }, ref) => {
  const t = useT('auth.passwordRules');
  const [shown, setShown] = useState(false);
  // The input is LTR on its own (Latin password, symbols must not reorder) while the button sits at the page's logical end:
  // left in Arabic, so the input's padding goes on its start (LTR left) there, on its end (right) in English.
  const pad = useLocale() === 'ar' ? 'ps-12' : 'pe-12';
  return (
    <Field label={label} htmlFor={id} error={error}>
      <div className="relative">
        <TextInput
          {...rest}
          ref={ref}
          id={id}
          type={shown ? 'text' : 'password'}
          dir="ltr"
          aria-invalid={error ? true : rest['aria-invalid']}
          className={cn(pad, className)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={shown ? t('hide') : t('show')}
          aria-pressed={shown}
          onClick={() => setShown(s => !s)}
          className="absolute end-0 top-0 text-muted-foreground"
        >
          <span className="relative h-5 w-5">
            <Eye
              aria-hidden="true"
              strokeWidth={1.75}
              className={cn(
                'absolute inset-0 h-5 w-5 transition-opacity duration-150 motion-reduce:transition-none',
                shown ? 'opacity-0' : 'opacity-100'
              )}
            />
            <EyeOff
              aria-hidden="true"
              strokeWidth={1.75}
              className={cn(
                'absolute inset-0 h-5 w-5 transition-opacity duration-150 motion-reduce:transition-none',
                shown ? 'opacity-100' : 'opacity-0'
              )}
            />
          </span>
        </Button>
      </div>
    </Field>
  );
});
PasswordField.displayName = 'PasswordField';
