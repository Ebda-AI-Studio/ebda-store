'use client';

/**
 * The template gallery (brief B6, plan F44/F58-F61/F25, Ruling EPUX-3): a sheet over the editor.
 * «All» + one tab per built business type, a card per look (the same `LookTabs` / `LookResults` the
 * onboarding picker uses), the current look marked. The details pane does NOT exist until a look is
 * picked: before a pick the grid owns the full width (4 columns from 1280 px); a pick slides the pane in
 * from the end side (mirrored in RTL; a bottom sheet on phones) and the grid returns to 3 columns. The
 * pane shows what the card does not (the idea, the product page and mobile home crops when shipped, a
 * demo link) and the keep / reset choice with the one primary button. The registry (`LOOKS`, `status`) is
 * the only source of looks. The big live preview is the existing one: the proposal is rendered over the
 * merchant's OWN content in the canvas (`/look/preview`), and nothing is written until Apply.
 * Native <dialog>: focus trap, Escape (closes the pane first, then the gallery), focus returns to the
 * button that opened it. Focus moves into the pane on a pick and back to the card when it closes.
 */
import { Button } from '@/components/ui/Button';
import { useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useLocale } from 'next-intl';
import { ExternalLink, X } from 'lucide-react';
import { TEMPLATE_FAMILIES, getLook, type LookId } from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { LookResults } from '@/components/looks/LookCard';
import {
  LookTabs,
  defaultPickerTab,
  pickerTabs,
  type PickerTab,
} from '@/components/looks/LookTabs';
import { useRestoreFocus } from '../_lib/use-restore-focus';
import type { LookDesignChoice } from './LookSwitchPane';

export function TemplateGallery({
  currentLook,
  busy,
  onPreview,
  onClose,
}: {
  currentLook: LookId | null;
  busy: boolean;
  onPreview: (lookId: string, design: LookDesignChoice) => void;
  onClose: () => void;
}) {
  const t = useT('builder.look');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const uid = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useRestoreFocus();
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const tabs = pickerTabs(currentLook);
  const [tab, setTab] = useState<PickerTab>(() => defaultPickerTab(currentLook));
  const [picked, setPicked] = useState<LookId | null>(null);
  const [design, setDesign] = useState<LookDesignChoice>('keep');
  const cards = useRef(new Map<string, HTMLButtonElement | null>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusPane = useRef(false);

  const detail = getLook(picked);
  const panelId = `${uid}-panel`;

  // Focus moves into the pane when a look is picked (not on every re-render of the same pick).
  useEffect(() => {
    if (picked && focusPane.current) {
      focusPane.current = false;
      headingRef.current?.focus();
    }
  }, [picked]);

  function pick(id: LookId) {
    focusPane.current = true;
    setPicked(id);
    // Picking the same card again: the pane is already open, so put focus into it directly.
    if (id === picked) {
      focusPane.current = false;
      headingRef.current?.focus();
    }
  }
  function closePane() {
    const was = picked;
    setPicked(null);
    if (was) requestAnimationFrame(() => cards.current.get(was)?.focus());
  }

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={e => {
        if (picked) {
          e.preventDefault();
          closePane();
        } else onClose();
      }}
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      aria-labelledby={`${uid}-title`}
      className="m-auto flex max-h-[calc(100dvh-2rem)] w-[min(72rem,calc(100vw-2rem))] flex-col rounded-lg border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/60"
      data-testid="look-switch-pane"
    >
      <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <h2 id={`${uid}-title`} className="text-lg font-semibold">
            {t('galleryTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('galleryIntro')}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          onClick={onClose}
          aria-label={t('closeLabel')}
          data-testid="gallery-close"
        >
          <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto p-5" data-testid="gallery-grid">
          <LookTabs
            tabs={tabs}
            active={tab}
            onChange={setTab}
            locale={locale}
            idPrefix={uid}
            panelId={panelId}
            label={t('families')}
          />
          <div id={panelId} role="tabpanel" aria-labelledby={`${uid}-tab-${tab}`}>
            <LookResults
              tab={tab}
              tabs={tabs}
              locale={locale}
              keepId={currentLook}
              currentId={currentLook}
              pickedId={picked}
              onPick={pick}
              wide={!detail}
              cardRef={(id, el) => cards.current.set(id, el)}
            />
          </div>
        </div>

        {detail && (
          <DetailPane
            key="pane"
            look={detail}
            locale={locale}
            uid={uid}
            current={detail.id === currentLook}
            busy={busy}
            design={design}
            onDesign={setDesign}
            onTry={() => !busy && onPreview(detail.id, design)}
            onClose={closePane}
            headingRef={headingRef}
          />
        )}
      </div>
    </dialog>
  );
}

function DetailPane({
  look,
  locale,
  uid,
  current,
  busy,
  design,
  onDesign,
  onTry,
  onClose,
  headingRef,
}: {
  look: NonNullable<ReturnType<typeof getLook>>;
  locale: 'ar' | 'en';
  uid: string;
  current: boolean;
  busy: boolean;
  design: LookDesignChoice;
  onDesign: (d: LookDesignChoice) => void;
  onTry: () => void;
  onClose: () => void;
  headingRef: RefObject<HTMLHeadingElement>;
}) {
  const t = useT('builder.look');
  const family = TEMPLATE_FAMILIES.find(f => f.id === look.template);
  const demoUrl = httpsOnly(look.demoUrl);
  const [entered, setEntered] = useState(false);
  const swipe = useRef<number | null>(null);
  // Mounted off-screen, then slid in on the next frame (transform + opacity only; instant under reduced motion).
  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const onDown = (e: PointerEvent) => {
    swipe.current = e.clientY;
  };
  const onUp = (e: PointerEvent) => {
    if (swipe.current !== null && e.clientY - swipe.current > 48) onClose();
    swipe.current = null;
  };

  return (
    <>
      {/* Phones: the dim backdrop behind the sheet; a tap closes it. */}
      <button
        data-ui="handle"
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-10 bg-black/40 lg:hidden"
      />
      <aside
        aria-label={t('detailLabel')}
        data-testid="gallery-detail"
        data-entered={entered}
        className={`flex min-h-0 flex-col overflow-y-auto bg-card transition-[transform,opacity] duration-[250ms] ease-[var(--ebda-ease)] motion-reduce:translate-x-0 motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:max-h-[85dvh] max-lg:rounded-t-lg max-lg:border-t max-lg:border-border max-lg:shadow-xl lg:w-80 lg:shrink-0 lg:border-s lg:border-border lg:bg-background ${
          entered
            ? 'translate-y-0 opacity-100 lg:translate-x-0'
            : 'max-lg:translate-y-full lg:translate-x-full lg:rtl:-translate-x-full opacity-0'
        }`}
      >
        <button
          data-ui="handle"
          type="button"
          onPointerDown={onDown}
          onPointerUp={onUp}
          onClick={onClose}
          aria-label={t('closeLabel')}
          className="flex h-11 w-full shrink-0 touch-none items-center justify-center lg:hidden"
        >
          <span className="h-1.5 w-12 rounded-full bg-muted-foreground/30" />
        </button>
        <div className="space-y-4 p-5 max-lg:pt-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3
                ref={headingRef}
                tabIndex={-1}
                className="text-lg font-semibold text-foreground focus:outline-none"
              >
                {look.name[locale]}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {family ? (locale === 'ar' ? family.verticalAr : family.verticalEn) : ''}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              type="button"
              onClick={onClose}
              aria-label={t('closeLabel')}
              className="-me-2 max-lg:hidden"
              data-testid="pane-close"
            >
              <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>

          <p className="line-clamp-4 text-sm text-foreground">{look.idea[locale]}</p>

          {look.paneCrops && <PaneCrops id={look.id} />}

          {demoUrl && (
            <a
              href={demoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 text-sm text-primary-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              {t('demoLink')}
              <ExternalLink
                className="h-4 w-4"
                strokeWidth={1.75}
                aria-hidden="true"
                data-testid="demo-icon"
              />
            </a>
          )}

          {!current && (
            <fieldset className="space-y-1" disabled={busy}>
              <legend className="mb-1 text-sm font-medium text-foreground">
                {t('galleryDesign')}
              </legend>
              {(['keep', 'reset'] as const).map(k => (
                <label
                  key={k}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border px-3 text-sm sm:min-h-10"
                >
                  <input
                    type="radio"
                    className="accent-primary"
                    name={`${uid}-design`}
                    checked={design === k}
                    onChange={() => onDesign(k)}
                  />
                  <span>{t(k === 'keep' ? 'galleryKeep' : 'galleryReset')}</span>
                </label>
              ))}
            </fieldset>
          )}

          {current ? (
            <p className="text-sm text-muted-foreground" data-testid="pane-current">
              {t('thisIsCurrent')}
            </p>
          ) : (
            <Button
              type="button"
              size="lg"
              className="w-full font-semibold"
              aria-busy={busy || undefined}
              onClick={onTry}
              data-testid="look-preview"
            >
              {busy ? t('previewing') : t('tryCta')}
            </Button>
          )}
          <p className="text-sm text-muted-foreground">{t('nothingChanges')}</p>
        </div>
      </aside>
    </>
  );
}

/** A demo link opens only over https: anything else (javascript:, http:, a malformed value) is not shown. */
export function httpsOnly(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The product page and mobile home crops; one that fails to load is dropped, never a broken image. */
function PaneCrops({ id }: { id: string }) {
  const t = useT('builder.look');
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const kinds = (['product', 'mobile'] as const).filter(k => !failed[k]);
  if (kinds.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      {kinds.map(kind => (
        <img
          key={kind}
          src={`/looks/${id}-${kind}.webp`}
          alt={t(kind === 'product' ? 'cropProduct' : 'cropMobile')}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(f => ({ ...f, [kind]: true }))}
          className="aspect-[4/5] w-full rounded-md border border-border bg-muted object-cover object-top"
        />
      ))}
    </div>
  );
}
