'use client';

import { useCallback } from 'react';
import { useToast } from '@ebda/ui';
import { apiPost } from '@/lib/api';
import { useT } from '@/i18n/useT';

/** How long the Undo stays on screen (UX audit #6: 5 to 10 s). */
const UNDO_TOAST_MS = 8000;

interface UndoDeleteOptions {
  /** The success toast the delete already showed ("Product deleted"). */
  title: string;
  message?: string;
  /** The named thing, for the "restored" confirmation. */
  name: string;
  /** The API's restore endpoint (POST). ONLY pass this when the API really restores; a hard delete gets no undo. */
  restoreEndpoint: string;
  /** Reload the list after a successful restore. */
  onRestored: () => void | Promise<void>;
}

/**
 * Delete-success toast with an inline "Undo" that calls the restore endpoint. Honest by construction: it needs a
 * `restoreEndpoint`, so a screen whose API only hard-deletes cannot show one (it keeps its confirm dialog instead).
 */
export function useUndoToast() {
  const toast = useToast();
  const t = useT('components.undoDelete');
  const { addToast } = toast;

  const undoableDelete = useCallback(
    ({ title, message, name, restoreEndpoint, onRestored }: UndoDeleteOptions) => {
      addToast({
        type: 'success',
        title,
        message,
        duration: UNDO_TOAST_MS,
        action: {
          label: t('undo'),
          onClick: () => {
            void (async () => {
              const { error } = await apiPost(restoreEndpoint);
              if (error) {
                addToast({
                  type: 'error',
                  title: t('failedTitle'),
                  // The API's own reason (plan limit, SKU already used...) when it sent one: retrying would fail the same way.
                  message: error.message || t('failedBody', { name }),
                  duration: 8000,
                });
                return;
              }
              addToast({
                type: 'success',
                title: t('restoredTitle'),
                message: t('restoredBody', { name }),
              });
              await onRestored();
            })();
          },
        },
      });
    },
    [addToast, t]
  );

  return { undoableDelete };
}
