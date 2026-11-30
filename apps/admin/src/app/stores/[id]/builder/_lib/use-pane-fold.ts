'use client';

/**
 * Which side panes are folded away (brief B5.3). Saved choice first; with none, a laptop-wide window on the
 * desktop device starts with the settings pane folded until a section is selected. `[` / `]` fold the sections
 * / settings pane (desktop only, ignored while typing, composing or with a dialog open). Selecting a section
 * unfolds the settings pane without saving: only the buttons and shortcuts write the merchant's choice.
 *
 * The initial state is derived synchronously on the client (lazy initialiser), so a laptop never renders the
 * settings pane open and then animates it shut.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { laptopDefaultCollapsed, readPaneCollapsed, writePaneCollapsed } from './pane-width';

type PaneSide = 'start' | 'end';
type Folded = Record<PaneSide, boolean>;

/** Keys must not fire in a text field, an editor, an IME composition, or over a dialog. */
export function shortcutBlocked(e: KeyboardEvent): boolean {
  if (e.isComposing || e.repeat || e.defaultPrevented) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  const el = e.target as HTMLElement | null;
  if (
    el?.closest?.(
      'input, textarea, select, [role="textbox"], [role="combobox"], [contenteditable]:not([contenteditable="false"])'
    )
  )
    return true;
  if (el?.isContentEditable) return true;
  return !!document.querySelector('dialog[open], [aria-modal="true"]');
}

export function usePaneFold(
  selectedSectionId: string | null,
  /** The device the editor opens on (remembered one, else the one that fits the window). */
  initialDevice: () => 'desktop' | 'tablet' | 'mobile'
) {
  const [folded, setFolded] = useState<Folded>(() =>
    typeof window === 'undefined'
      ? { start: false, end: false }
      : {
          start: readPaneCollapsed('start') ?? false,
          end:
            readPaneCollapsed('end') ??
            laptopDefaultCollapsed({
              windowWidth: window.innerWidth,
              device: initialDevice(),
              hasSelection: false,
            }),
        }
  );
  const foldedRef = useRef(folded);
  const focusAfter = useRef<{ side: PaneSide; to: 'open' | 'close' } | null>(null);

  // After a fold the focus follows the control that replaced the one that was used (never lost to <body>).
  useEffect(() => {
    const f = focusAfter.current;
    if (!f) return;
    focusAfter.current = null;
    document.querySelector<HTMLElement>(`[data-testid="pane-${f.to}-${f.side}"]`)?.focus();
  }, [folded]);

  const toggle = useCallback((side: PaneSide, via: 'button' | 'key' = 'button') => {
    const next = !foldedRef.current[side];
    foldedRef.current = { ...foldedRef.current, [side]: next };
    writePaneCollapsed(side, next);
    const active = document.activeElement;
    const inPane = !!active?.closest(`[data-resizable-pane="${side}"]`);
    if (via === 'button' || inPane || !active || active === document.body) {
      focusAfter.current = { side, to: next ? 'open' : 'close' };
    }
    setFolded(foldedRef.current);
  }, []);

  /** Unfold without saving (a section was selected, the tree was asked for focus). */
  const reveal = useCallback((side: PaneSide) => {
    if (!foldedRef.current[side]) return;
    foldedRef.current = { ...foldedRef.current, [side]: false };
    setFolded(foldedRef.current);
  }, []);

  useEffect(() => {
    if (selectedSectionId) reveal('end');
  }, [selectedSectionId, reveal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '[' && e.key !== ']') return;
      if (window.innerWidth < 1024 || shortcutBlocked(e)) return;
      e.preventDefault();
      toggle(e.key === '[' ? 'start' : 'end', 'key');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggle]);

  return { folded, toggle, reveal };
}
