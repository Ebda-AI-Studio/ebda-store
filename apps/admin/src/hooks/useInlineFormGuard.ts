'use client';

import { useCallback, useRef, useState } from 'react';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';

/**
 * Unsaved-changes guard for an INLINE add/edit panel (a form that opens on the page instead of being its own page).
 * It compares the panel's value with a snapshot taken when the panel opened (or when `scopeKey`, e.g. the edited
 * id, changes) and registers with `useUnsavedChangesGuard` only while they differ. So opening a panel and closing it
 * untouched never prompts, and typed text is protected on link clicks, Back, sign-out and closing the tab.
 * Call `markClean()` right after a successful save (the panel often stays on screen for a moment).
 */
export function useInlineFormGuard(
  open: boolean,
  value: unknown,
  scopeKey: string | null = null,
  /** Something other than typed text is in flight (writes that must finish): leaving warns while it is true. */
  busy = false
): { markClean: () => void } {
  const [, bump] = useState(0);
  const snap = open ? JSON.stringify(value) : '';
  const base = useRef<{ key: string | null; snap: string } | null>(null);
  const latest = useRef(snap);
  latest.current = snap;
  if (!open) base.current = null;
  else if (!base.current || base.current.key !== scopeKey) base.current = { key: scopeKey, snap };
  const dirty = busy || (open && base.current !== null && snap !== base.current.snap);
  useUnsavedChangesGuard(dirty);
  const markClean = useCallback(() => {
    if (base.current) base.current = { key: base.current.key, snap: latest.current };
    bump(n => n + 1);
  }, []);
  return { markClean };
}
