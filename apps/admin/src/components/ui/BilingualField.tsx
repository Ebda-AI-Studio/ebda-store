'use client';

/**
 * One bilingual field = ONE group (B7.2): a group label, then the two language inputs stacked with an 8px gap, the
 * primary language on top. Each input carries a small language tag inside its start edge (the label carries the
 * meaning, the tag only says which side you are typing), sets its own `lang` and `dir`, and takes its accessible
 * name from the group label + the tag. The AI helper sits ONCE per group, at the end of the label row.
 *
 * Presentational and controlled: the page owns the values and the single PUT. Logical utilities only, so the whole
 * group mirrors in RTL.
 */
import { useId, type ReactNode } from 'react';
import { cn } from '@ebda/ui/cn';
import { useT } from '@/i18n/useT';
import { FIELD_CLASSES, TEXTAREA_CLASSES } from './tokens';

export type BilingualLang = 'ar' | 'en';

interface BilingualSide {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  maxLength?: number;
  /** Provenance chip / hand-back control for this side (renders under the input only when it has content). */
  badge?: ReactNode;
}

interface Props {
  /** Group label (14px, weight 500): «اسم المنتج». */
  label: ReactNode;
  /** Language shown first. */
  primary: BilingualLang;
  ar: BilingualSide;
  en: BilingualSide;
  multiline?: boolean;
  rows?: number;
  required?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  /** The group's one AI helper (a `ghost` 32px button); placed at the end of the label row. */
  assist?: ReactNode;
  className?: string;
  testId?: string;
}

export function BilingualField({
  label,
  primary,
  ar,
  en,
  multiline = false,
  rows = 4,
  required = false,
  error,
  hint,
  assist,
  className,
  testId,
}: Props) {
  const t = useT('components.bilingualField');
  const id = useId();
  const labelId = `${id}-label`;
  const order: BilingualLang[] = primary === 'ar' ? ['ar', 'en'] : ['en', 'ar'];
  const side = { ar, en };

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn('flex min-w-0 flex-col gap-2', className)}
      data-testid={testId}
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <span id={labelId} className="text-sm font-medium text-foreground">
          {label}
        </span>
        {assist}
      </div>
      {order.map(lang => {
        const s = side[lang];
        const tagId = `${id}-${lang}-tag`;
        const inputId = `${id}-${lang}`;
        const common = {
          id: inputId,
          lang,
          dir: lang === 'ar' ? ('rtl' as const) : ('ltr' as const),
          value: s.value,
          placeholder: s.placeholder,
          maxLength: s.maxLength,
          // Only the primary side is required: the other language can be filled by the AI helper later.
          required: required && lang === primary,
          'aria-labelledby': `${labelId} ${tagId}`,
          'aria-invalid': error ? true : undefined,
          'data-lang': lang,
        };
        return (
          <div key={lang} className="flex min-w-0 flex-col gap-1" data-side={lang}>
            {/* Each side lays out in its own direction, so the tag sits at the start edge of ITS text. */}
            <div className="relative" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
              <span
                id={tagId}
                lang={lang}
                className={cn(
                  'pointer-events-none absolute start-2 z-10 inline-flex h-6 items-center rounded-md bg-muted px-2 text-xs font-medium text-muted-ink',
                  multiline ? 'top-2' : 'top-1/2 -translate-y-1/2'
                )}
              >
                {lang === 'ar' ? t('tagAr') : t('tagEn')}
              </span>
              {multiline ? (
                <textarea
                  {...common}
                  rows={rows}
                  onChange={e => s.onChange(e.target.value)}
                  className={cn(TEXTAREA_CLASSES, 'ps-20')}
                />
              ) : (
                <input
                  {...common}
                  type="text"
                  onChange={e => s.onChange(e.target.value)}
                  className={cn(FIELD_CLASSES, 'ps-20')}
                />
              )}
            </div>
            {s.maxLength !== undefined ? (
              <div className="flex items-center justify-between gap-2">
                <bdi dir="ltr" className="text-xs tabular-nums text-muted-foreground">
                  {String(s.value.length)} / {String(s.maxLength)}
                </bdi>
                {s.badge}
              </div>
            ) : (
              <div className="flex justify-end empty:hidden">{s.badge}</div>
            )}
          </div>
        );
      })}
      {error ? (
        <p role="alert" className="text-sm text-destructive-ink">
          {error}
        </p>
      ) : hint ? (
        <p className="text-sm text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
