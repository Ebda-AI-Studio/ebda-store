import { requestConfirm } from '@/hooks/useConfirm';

/**
 * The ONE place that knows whether a form on screen has unsaved changes, and the ONE way to ask before leaving.
 * `useUnsavedChangesGuard` registers here while a form is dirty. Anything that navigates without an `<a>` click
 * (the command palette, sign-out, the language switch) calls `confirmLeaveIfDirty()` first: it resolves true at once
 * when nothing is dirty, otherwise opens the admin confirm dialog and resolves with the merchant's answer.
 */
interface GuardCopy {
  object: string;
  consequence: string;
  confirmLabel: string;
}

const guards = new Map<symbol, () => GuardCopy>();

/** Register a dirty form. Returns the unregister function. */
export function registerUnsavedGuard(getCopy: () => GuardCopy): () => void {
  const id = Symbol('unsaved-guard');
  guards.set(id, getCopy);
  return () => {
    guards.delete(id);
  };
}

export function hasUnsavedChanges(): boolean {
  return guards.size > 0;
}

/** True when it is fine to leave (nothing dirty, or the merchant chose to leave). */
export function confirmLeaveIfDirty(): Promise<boolean> {
  const getCopy = [...guards.values()].at(-1);
  if (!getCopy) return Promise.resolve(true);
  return requestConfirm({ ...getCopy(), tone: 'danger' });
}

/**
 * Run `proceed` once it is fine to leave. With nothing dirty it runs SYNCHRONOUSLY (same tick as the click, exactly
 * as before the guard existed); with a dirty form it runs only after the merchant confirms.
 */
export function runIfLeaveConfirmed(proceed: () => void): void {
  if (!hasUnsavedChanges()) {
    proceed();
    return;
  }
  void confirmLeaveIfDirty().then(ok => {
    if (ok) proceed();
  });
}
