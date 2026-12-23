'use client';

import type { ReactNode } from 'react';
import { ErrorState } from './ErrorState';

interface LoadedListProps {
  /** The failed load's already-localized message; null when the last load worked. */
  error: string | null;
  onRetry: () => void;
  /** Rows from an earlier load are still on screen: they stay, under a small error. */
  hasRows: boolean;
  /** Inside a card or a picker: the small error, with no frame of its own. */
  compact?: boolean;
  /** The list together with its "nothing here yet" block. */
  children: ReactNode;
}

/**
 * A list that could not be read is not an empty list. When the load failed and there are no rows, only the error and
 * its retry show, so "no customers yet" never stands next to (or instead of) "too many requests" (register row 4204).
 */
export function LoadedList({ error, onRetry, hasRows, compact, children }: LoadedListProps) {
  if (error === null) return <>{children}</>;
  return (
    <>
      <ErrorState compact={compact || hasRows} message={error} onRetry={onRetry} />
      {hasRows && children}
    </>
  );
}
