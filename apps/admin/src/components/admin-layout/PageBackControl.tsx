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
 * A sub-page with a parent shows a link to the parent and no back icon button; a page without a parent may show
 * one back icon button; never both. It sits in its own leading column beside the title block, never inside it,
 * so its 44px target (min-h-11 min-w-11, a real box, no overlay) cannot overlap the title. The arrow is
 * `ArrowStart`, so it points to the inline-start edge (right in RTL, left in LTR). The parent's name shows from
 * 640px up; below that the arrow alone carries it (aria-label and title hold the name).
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
        aria-label={parent.label}
        title={parent.label}
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <ArrowStart className="h-5 w-5" />
        <span className="hidden sm:inline">{parent.label}</span>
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
