'use client';

/**
 * Which side panes are folded away (brief B5.3). Saved choice first; with none, a laptop-wide window on the
 * desktop device starts with the settings pane folded until a section is selected. `[` / `]` fold the sections
 * / settings pane (desktop only, ignored while typing in a field). Selecting a section unfolds the settings
 * pane without saving: only the buttons and shortcuts write the merchant's choice.
 */
import { useCallback, useEffect, useState } from 'react';
import { laptopDefaultCollapsed, readPaneCollapsed, writePaneCollapsed } from './pane-width';

export type PaneSide = 'start' | 'end';

export function usePaneFold(
  selectedSectionId: string | null,
  /** The device the editor opens on (remembered one, else the one that fits the window). */
  initialDevice: () => 'desktop' | 'tablet' | 'mobile'
) {
  const [folded, setFolded] = useState<Record<PaneSide, boolean>>({ start: false, end: false });

  useEffect(() => {
    setFolded({
      start: readPaneCollapsed('start') ?? false,
      end:
        readPaneCollapsed('end') ??
        laptopDefaultCollapsed({
          windowWidth: window.innerWidth,
          device: initialDevice(),
          hasSelection: false,
        }),
    });
    // once, on mount: the device is read from storage at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = useCallback((side: PaneSide) => {
    setFolded(f => {
      const next = !f[side];
      writePaneCollapsed(side, next);
      return { ...f, [side]: next };
    });
  }, []);

  /** Unfold without saving (a section was selected, the tree was asked for focus). */
  const reveal = useCallback((side: PaneSide) => {
    setFolded(f => (f[side] ? { ...f, [side]: false } : f));
  }, []);

  useEffect(() => {
    if (selectedSectionId) reveal('end');
  }, [selectedSectionId, reveal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== '[' && e.key !== ']') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.defaultPrevented || window.innerWidth < 1024) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))
        return;
      e.preventDefault();
      toggle(e.key === '[' ? 'start' : 'end');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggle]);

  return { folded, toggle, reveal };
}
