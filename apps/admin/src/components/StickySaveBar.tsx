'use client';

import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';

interface StickySaveBarProps {
  /** The form has unsaved changes. The bar renders nothing while this is false. */
  dirty: boolean;
  onSave: () => void;
  onReset: () => void;
  saving?: boolean;
  /** Optional outcome label: "احفظ الشحن" beats a page of identical "حفظ" buttons (rule 9). */
  saveLabel?: string;
  /**
   * The last save's refusal, already in the admin's language (`apiRequest` maps it). Shown IN the bar, where the merchant
   * just pressed Save: a banner at the top of a long form is off screen, so a failed save looked like nothing happened
   * (2026-11-10, the product edit page's 500 showed only "unsaved changes", Ruling ADMIN-ERR-1).
   */
  error?: string | null;
  /**
   * The product form's bar (B7.4): always on screen so the page's one gold button never scrolls away, 56px tall,
   * hairline top on `bg-card`. The dirty line shows only while dirty, and the quiet button is a real «إلغاء»
   * (`onCancel`) that leaves the page, not the undo.
   */
  persistent?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
  /** Overrides the dirty line (the product form says «فيه تعديلات ما اتحفظتش»). */
  dirtyLabel?: string;
}

/**
 * Edit forms longer than one screen (rule 5): one Save per page, shown only while dirty, sitting above the mobile
 * bottom nav (`--bottom-chrome`). Also warns before the tab closes with unsaved changes.
 */
export function StickySaveBar({
  dirty,
  onSave,
  onReset,
  saving = false,
  saveLabel,
  error,
  persistent = false,
  onCancel,
  cancelLabel,
  dirtyLabel,
}: StickySaveBarProps) {
  const t = useT('components.stickySaveBar');

  useUnsavedChangesGuard(dirty);

  if (!dirty && !persistent) return null;
  return (
    <div
      role="region"
      aria-label={t('regionLabel')}
      className={
        persistent
          ? 'fixed inset-x-0 bottom-[calc(var(--bottom-chrome))] z-30 flex min-h-14 items-center border-t border-border bg-card px-4 lg:start-72'
          : 'fixed inset-x-0 bottom-[calc(var(--bottom-chrome))] z-30 border-t border-border bg-card/95 px-4 py-3 shadow-xl backdrop-blur-md lg:start-72'
      }
    >
      <div
        className={`mx-auto flex w-full page-full items-center justify-between gap-3 ${persistent ? '' : 'flex-wrap'}`}
      >
        {saving ? (
          // A slow save (a long price grid) must say it is working, not keep showing "unsaved changes". It wins over the
          // last error too: a page that keeps its old error during a retry would otherwise look idle (#1524 finding 5).
          <p className="text-sm text-foreground" role="status" aria-live="polite">
            {t('saving')}
          </p>
        ) : error ? (
          <p className="text-sm font-medium text-destructive-ink" role="alert">
            {error}
          </p>
        ) : dirty ? (
          <p className="text-sm text-foreground" role="status">
            {dirtyLabel ?? t('dirtyMessage')}
          </p>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={onCancel ?? onReset} disabled={saving}>
            {onCancel ? (cancelLabel ?? t('cancel')) : t('reset')}
          </Button>
          <Button type="button" onClick={onSave} disabled={saving} isLoading={saving}>
            {saveLabel ?? t('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
