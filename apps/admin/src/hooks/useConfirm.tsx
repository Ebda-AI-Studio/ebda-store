'use client';

import { useCallback, useEffect, useState } from 'react';
import { ConfirmActionModal } from '../components/ConfirmActionModal';
import { useT } from '@/i18n/useT';

export interface ConfirmOptions {
  /** The named thing: "المنتج «قميص أبيض»". Shown as the dialog title. */
  object: string;
  /** One sentence: what happens when the merchant says yes. */
  consequence: string;
  /** Names the outcome: "امسح المنتج", never "تأكيد". */
  confirmLabel: string;
  /** `danger` (default for deletes) paints the confirm button destructive. */
  tone?: 'danger' | 'default';
  /** Names the safe way out when the default «Cancel» would read like the confirm button («Keep the order»). */
  cancelLabel?: string;
  /**
   * Keep the dialog open, its button busy under this name, after the yes. The caller ends it with `closeConfirm()` or
   * `failConfirm(reason)` once the work is done and the screen behind shows the result.
   */
  busyLabel?: string;
}

type Pending = ConfirmOptions & {
  resolve: (ok: boolean) => void;
  busy?: boolean;
  error?: string;
};

// One dialog at a time, owned by the <ConfirmHost/> mounted in AdminLayout. A module-level channel (not React
// context) keeps `useConfirm()` usable from any page without a provider wrapper per route.
let current: Pending | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

/** Open the dialog. Resolves true on confirm, false on cancel / ESC / backdrop. A second call cancels the first. */
export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    current?.resolve(false);
    current = { ...options, resolve };
    emit();
  });
}

/** The held work finished: close the dialog. */
export function closeConfirm(): void {
  if (!current?.busy) return;
  current = null;
  emit();
}

/** The held work failed: the dialog stays, with the reason and a way out. */
export function failConfirm(reason: string): void {
  if (!current?.busy) return;
  current = { ...current, busy: false, error: reason };
  emit();
}

/** `const confirm = useConfirm(); if (await confirm({ object, consequence, confirmLabel })) { ... }` */
export function useConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  return useCallback((options: ConfirmOptions) => requestConfirm(options), []);
}

/** Renders the pending confirmation. Mount once (AdminLayout does). */
export function ConfirmHost() {
  const t = useT('components.confirm');
  const [pending, setPending] = useState<Pending | null>(current);

  useEffect(() => {
    const sync = () => setPending(current);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const settle = (ok: boolean) => {
    const p = current;
    // the work behind a held dialog is running: nothing closes it but its caller
    if (p?.busy) return;
    current = ok && p?.busyLabel ? { ...p, busy: true } : null;
    setPending(current);
    p?.resolve(ok);
  };

  return (
    <ConfirmActionModal
      open={pending !== null}
      title={pending?.object ?? ''}
      description={pending?.consequence ?? ''}
      confirmLabel={(pending?.busy ? pending.busyLabel : pending?.confirmLabel) ?? ''}
      cancelLabel={pending?.error ? t('close') : (pending?.cancelLabel ?? t('cancel'))}
      isLoading={pending?.busy}
      error={pending?.error}
      variant={(pending?.tone ?? 'danger') === 'danger' ? 'destructive' : 'default'}
      onConfirm={() => settle(true)}
      onClose={() => settle(false)}
    />
  );
}
