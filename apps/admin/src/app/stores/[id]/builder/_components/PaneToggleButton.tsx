'use client';

/**
 * Fold / unfold buttons for the editor's side panes (brief B5.3). Desktop only (`lg` up): below it the panes are
 * drawers with their own close. The glyph names the screen side the pane sits on, so `side` (start/end of the
 * reading direction) is resolved against `rtl`. Close lives in the pane's header at the edge next to the
 * canvas; open is pinned at the canvas's top corner on that side. Open is the only way back to a folded pane
 * with a pointer, so it is a full 44 px target (the close buttons keep the 32 px chrome size).
 */
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { Button } from '@/components/ui/Button';

type Side = 'start' | 'end';

const onLeft = (side: Side, rtl: boolean) => (side === 'start') === !rtl;

export function PaneToggleButton({
  mode,
  side,
  rtl,
  label,
  shortcut,
  controls,
  onClick,
  className = '',
}: {
  mode: 'close' | 'open';
  side: Side;
  rtl: boolean;
  label: string;
  /** The key that does the same thing, shown in the tooltip and exposed as aria-keyshortcuts. */
  shortcut: string;
  /** id of the pane this button folds / unfolds (aria-controls). */
  controls: string;
  onClick: () => void;
  className?: string;
}) {
  const left = onLeft(side, rtl);
  const Icon =
    mode === 'close'
      ? left
        ? PanelLeftClose
        : PanelRightClose
      : left
        ? PanelLeftOpen
        : PanelRightOpen;
  return (
    <Button
      type="button"
      variant={mode === 'open' ? 'outline' : 'ghost'}
      size={mode === 'open' ? 'icon-lg' : 'icon-sm'}
      aria-label={label}
      aria-controls={controls}
      aria-expanded={mode === 'close'}
      aria-keyshortcuts={shortcut}
      title={`${label} (${shortcut})`}
      data-testid={`pane-${mode}-${side}`}
      onClick={onClick}
      className={`max-lg:hidden ${className}`}
    >
      <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
    </Button>
  );
}
