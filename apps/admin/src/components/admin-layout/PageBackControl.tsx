'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { ArrowStart } from '../ArrowStart';

interface PageBackControlProps {
  /** Breadcrumb parent (UX:N-5). When set it IS the back control. */
  parent?: { label: string; href: string };
  /** A page without a parent may show one back icon button. */
  showBackButton: boolean;
  onBack: () => void;
  goBackLabel: string;
}

/**
 * The page header's ONE back control (PAGE-HEADER-BACK-1, ebda-foundation design/components.md "Page header").
 * A sub-page with a parent shows the breadcrumb link (`parent`) and no back icon button; a page without a parent
 * may show one back icon button; never both. The arrow is `ArrowStart`, so it points to the inline-start edge
 * (right in RTL, left in LTR). The breadcrumb text stays 12px; its 44px hit area (4 up to the bar's top edge,
 * 24 down over the title's first line: 4 + 16 + 24) comes from the `after` pseudo-element, so the bar does
 * not grow for it.
 */
export function PageBackControl({
  parent,
  showBackButton,
  onBack,
  goBackLabel,
}: PageBackControlProps) {
  if (parent) {
    return (
      <Link
        href={parent.href}
        data-back-control="breadcrumb"
        className="relative flex items-center gap-1 text-xs text-muted-foreground after:absolute after:-top-1 after:-bottom-6 after:inset-x-0 after:content-[''] hover:text-foreground"
      >
        <ArrowStart className="h-3 w-3" />
        {parent.label}
      </Link>
    );
  }
  if (!showBackButton) return null;
  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      onClick={onBack}
      data-back-control="button"
      className="shrink-0 justify-center text-muted-foreground"
      aria-label={goBackLabel}
    >
      <ArrowStart className="h-5 w-5" />
    </Button>
  );
}
