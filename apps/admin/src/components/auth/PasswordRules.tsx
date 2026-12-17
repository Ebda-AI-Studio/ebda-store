'use client';

import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useLocale } from 'next-intl';
import { PasswordRules as SharedPasswordRules } from '@ebda/ui';
import { cn } from '@ebda/ui/cn';
import { useT } from '@/i18n/useT';
import { Button } from '@/components/ui/Button';
import { Field, TextInput } from '@/components/ui/Field';

/**
 * Live password rules (UIUX B1.5): the SAME shared checklist the storefront renders (`@ebda/ui` PasswordRules over the
 * `@ebda/shared` policy), so the admin can never show fewer or different rules than the server enforces. Not met yet = muted
 * circle; met = green check; never red while typing. Only after a failed submit do the unmet rows turn red with a cross.
 * The wrapper `id` is what the input's `aria-describedby` points to.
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
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const t = useT('auth.passwordRules');
  return (
    <SharedPasswordRules
      id={id}
      value={password}
      locale={locale}
      // the heading uses the admin vocabulary (glossary); the rows come from the shared policy
      title={t('label')}
      submitted={submitted}
      className="mt-2"
    />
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
