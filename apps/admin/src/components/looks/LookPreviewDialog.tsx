'use client';

/**
 * A larger preview of one look (setup row 3417: the cards are small pictures). A native `<dialog>`, so focus is trapped,
 * Escape closes it and focus goes back to the button that opened it (same pattern as the builder's ConfirmDialog). The
 * picture is the look's real first screen at 2x in the language the merchant is using
 * (`/looks/large/<lookId>.<ar|en>.webp`, apps/admin/scripts/look-thumbs-live.mjs), so an English setup shows an English store.
 */
import type { LookDefinition, LookId } from '@ebda/shared';
import { useT } from '@/i18n/useT';

export const lookThumbSrc = (id: string, locale: 'ar' | 'en') =>
  locale === 'en' ? `/looks/${id}.en.webp` : `/looks/${id}.webp`;
const lookLargeSrc = (id: string, locale: 'ar' | 'en') => `/looks/large/${id}.${locale}.webp`;

export function LookPreviewDialog({
  look,
  locale,
  onPick,
  onClose,
}: {
  look: LookDefinition;
  locale: 'ar' | 'en';
  onPick: (id: LookId) => void;
  onClose: () => void;
}) {
  const t = useT('builder.look');
  return (
    <dialog
      ref={el => {
        if (el && !el.open) el.showModal();
      }}
      // This dialog opens inside the builder's template gallery (itself a <dialog onCancel onClose>): React bubbles cancel and
      // close through nested dialogs, so Escape here would also close the gallery. Handle them here and stop.
      onCancel={e => {
        e.stopPropagation();
        onClose();
      }}
      onClose={e => {
        e.stopPropagation();
        onClose();
      }}
      aria-labelledby={`look-preview-${look.id}`}
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      data-testid="look-preview-dialog"
      className="max-h-[calc(100dvh-2rem)] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-card p-0 text-foreground backdrop:bg-black/60"
    >
      <div className="space-y-3 p-4">
        <h2 id={`look-preview-${look.id}`} className="text-base font-semibold">
          {look.name[locale]}
        </h2>
        <img
          src={lookLargeSrc(look.id, locale)}
          alt=""
          width={780}
          height={976}
          decoding="async"
          className="block aspect-[4/5] w-full rounded-md border border-border bg-muted object-cover object-top"
          data-testid="look-preview-image"
        />
        <p className="text-sm text-muted-foreground">{look.forWhom[locale]}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            autoFocus
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-4 text-sm font-medium text-foreground hover:bg-accent"
          >
            {t('closeLabel')}
          </button>
          <button
            type="button"
            onClick={() => {
              onPick(look.id);
              onClose();
            }}
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90"
            data-testid="look-preview-pick"
          >
            {t('choose')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
