'use client';

/**
 * The accessible disclosure that replaces native <details> in the editor (plan F7): a real button with
 * `aria-expanded` / `aria-controls`, a lucide ChevronDown that rotates 180° over 200ms (no left/right so it needs no RTL flip), a 150ms ease-out
 * height change, off under `prefers-reduced-motion`. Controlled (`open` + `onOpenChange`) or uncontrolled.
 *
 * `variant="card"` is the product form's section card (B7.4): a 56px header button (18px 600 title, plus a one-line
 * `summary` while closed), a lucide chevron, and a 200ms height + opacity reveal that is instant under reduced
 * motion. The closed body stays mounted (form values and validation keep working) but is `invisible`, so it is out
 * of the tab order and the accessibility tree.
 */
import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@ebda/ui/cn';

export function Disclosure({
  title,
  badge,
  open,
  defaultOpen = false,
  onOpenChange,
  children,
  className,
  testId,
  variant = 'panel',
  summary,
  id: domId,
}: {
  title: ReactNode;
  /** Small marker shown after the title (e.g. "edited" dot). */
  badge?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  testId?: string;
  variant?: 'panel' | 'card';
  /** Card variant: one quiet line shown under the title while the section is closed. */
  summary?: ReactNode;
  /** Card variant: DOM id of the section, so a validation error can scroll it into view. */
  id?: string;
}) {
  const id = useId();
  const [inner, setInner] = useState(defaultOpen);
  const isOpen = open ?? inner;
  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setInner(next);
    onOpenChange?.(next);
  };
  if (variant === 'card') {
    return (
      <section
        id={domId}
        className={cn('scroll-mt-24 rounded-lg border border-border bg-card', className)}
        data-testid={testId}
        data-state={isOpen ? 'open' : 'closed'}
      >
        <button
          data-ui="row"
          type="button"
          id={`${id}-trigger`}
          aria-expanded={isOpen}
          aria-controls={`${id}-panel`}
          onClick={toggle}
          className="flex min-h-14 w-full items-center justify-between gap-3 rounded-lg px-4 py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2 text-lg font-semibold text-foreground">
              <span>{title}</span>
              {badge}
            </span>
            {!isOpen && summary ? (
              <span className="truncate text-sm text-muted-foreground">{summary}</span>
            ) : null}
          </span>
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.75}
            className={cn(
              'h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none',
              isOpen && 'rotate-180'
            )}
          />
        </button>
        <div
          id={`${id}-panel`}
          role="region"
          aria-labelledby={`${id}-trigger`}
          className={cn(
            'grid transition-[grid-template-rows,opacity,visibility] duration-200 ease-out motion-reduce:transition-none',
            isOpen ? 'grid-rows-[1fr] opacity-100' : 'invisible grid-rows-[0fr] opacity-0'
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="border-t border-border p-4 sm:p-6">{children}</div>
          </div>
        </div>
      </section>
    );
  }
  return (
    <div
      className={cn('rounded-lg border border-border bg-card', className)}
      data-testid={testId}
      data-state={isOpen ? 'open' : 'closed'}
    >
      <button
        data-ui="row"
        type="button"
        id={`${id}-trigger`}
        aria-expanded={isOpen}
        aria-controls={`${id}-panel`}
        onClick={toggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 text-start text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span>{title}</span>
          {badge}
        </span>
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn(
            'h-4 w-4 shrink-0 text-muted-ink transition-transform duration-200 motion-reduce:transition-none',
            isOpen && 'rotate-180'
          )}
        />
      </button>
      <div
        id={`${id}-panel`}
        role="region"
        aria-labelledby={`${id}-trigger`}
        hidden={!isOpen}
        className="border-t border-border p-3"
      >
        {children}
      </div>
    </div>
  );
}
